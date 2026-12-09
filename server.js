import http from 'node:http';
import dgram from 'node:dgram';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { randomUUID, timingSafeEqual } from 'node:crypto';
import { createRequire } from 'node:module';
import {
  sessionActive, authenticateRequest, cleanupSessions, createSession, invalidateSession, invalidateOtherSessions,
  addFriend, friendsOf, loginUser, lookupUser, normalizeName, normalizeUsername, publicUser,
  registerUser, removeFriend, validPassword, loadAppState, saveAppState,
  initializeStorage, closeStorage, usingMysql, validateSession,
} from './auth-db.mjs';
import { fileURLToPath } from 'node:url';
import { createSinglePortHttpsServer } from './single-port-https.mjs';
import { GroupCalls } from './group-calls.mjs';

const sea = (() => { try { return process.getBuiltinModule?.('node:sea'); } catch { return null; } })();
const isSea = Boolean(sea?.isSea?.());

const PORT = Number(process.env.PORT) || 3000
const HOST = process.env.CHATTERBOX_HOST || '0.0.0.0';
const MAX_HISTORY = 300;
const MAX_TEXT = 4000;
const MAX_NAME = 24;
const MAX_FULL_NAME = 60;
const MAX_DEVICE = 180;
const MAX_GROUP_NAME = 40;
const MAX_GROUP_MEMBERS = 64;
const MAX_BODY = 32 * 1024;
const MAX_FILE_MB = Number(process.env.MAX_FILE_MB) || 100;
const MAX_FILE_BYTES = MAX_FILE_MB * 1024 * 1024;
const TYPING_TTL = 6000;
const MAX_SEARCH_RESULTS = 60;
const MAX_CALL_HISTORY = 50;
const STUN_PORT = Number(process.env.STUN_PORT) || 3478;
const STUN_MAGIC_COOKIE = 0x2112a442;

const appDir = isSea ? path.dirname(process.execPath) : (typeof __dirname !== 'undefined' ? __dirname : path.dirname(fileURLToPath(import.meta.url)));
const publicDir = path.join(appDir, 'public');
const filesDir = process.env.CHATTERBOX_FILES_DIR ? path.resolve(process.env.CHATTERBOX_FILES_DIR) : path.join(appDir, 'uploads');
const tlsCertPath = path.resolve(process.env.TLS_CERT || path.join(appDir, 'certs', 'cert.pem'));
const tlsKeyPath = path.resolve(process.env.TLS_KEY || path.join(appDir, 'certs', 'key.pem'));
// A normal npm start reuses existing certificates without an extra HTTPS step.
// HTTPS=0 remains an explicit opt-out for loopback development and HTTP tests.
const httpsSetting = String(process.env.HTTPS || '').trim().toLowerCase();
const USE_HTTPS = httpsSetting
  ? httpsSetting === '1' || httpsSetting === 'true'
  : fs.existsSync(tlsCertPath) && fs.existsSync(tlsKeyPath);
const scheme = USE_HTTPS ? 'https' : 'http';

fs.mkdirSync(filesDir, { recursive: true });
const clients = new Map();      // connectionId -> { res, userId, name }
const knownUsers = new Map();   // userId -> name
const generalHistory = [];      // messages for the public room
const dmHistory = new Map();    // "dm:a:b" -> messages
const groups = new Map();       // groupId -> { id, name, members:Set<userId>, createdBy, time }
const groupHistory = new Map(); // groupId -> messages
const rooms = new Map();        // roomId -> { id, name, createdBy, time }
const roomHistory = new Map();  // roomId -> messages
const files = new Map();        // fileId -> { id, name, type, size, path, channel }
const inlineFileTypes = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
const typing = new Map();       // channelId -> Map<userId, expiresAt>
const callSessions = new Map(); // callId -> call metadata
const callHistory = new Map();  // userId -> [callId]
const finishedGroupCalls = new Map();
const groupCalls = new GroupCalls({
  getGroup: (channel) => channel.startsWith('group:') ? groups.get(channel.slice(6)) : null,
  isConnected: (id) => { const client = clients.get(id); return Boolean(client && liveClient(client)); },
  ownsConnection: (auth, id) => {
    const client = clients.get(id);
    return Boolean(client && client.userId === auth.id && client.sessionId === auth.sessionId && liveClient(client));
  },
  send: (id, event, data) => {
    const client = clients.get(id);
    if (client && liveClient(client)) client.res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  },
  broadcast: (channel, data) => deliverToChannel(parseChannel(channel), 'group-call', data),
  historyChanged: (ids) => {
    for (const id of ids) writeToUser(id, 'calls', { calls: callsFor(id) });
    if (usingMysql) scheduleStateSave();
  },
  publishCallMessage: (call) => {
    if (usingMysql) {
      finishedGroupCalls.set(call.callId, call);
      if (finishedGroupCalls.size > 2000) finishedGroupCalls.delete(finishedGroupCalls.keys().next().value);
    }
    return publishCallMessage(call);
  },
  activityChanged: () => broadcastCallActivity(),
});
let nextConnectionId = 1;
let saveTimer = null;

function serializeState() {
  const state = {
    generalHistory,
    dmHistory: [...dmHistory.entries()],
    groups: [...groups.values()].map((g) => ({ ...g, members: [...g.members] })),
    groupHistory: [...groupHistory.entries()],
    rooms: [...rooms.values()],
    roomHistory: [...roomHistory.entries()],
    callSessions: [...callSessions.entries()],
    callHistory: [...callHistory.entries()],
  };
  if (usingMysql) {
    state.groupCallHistory = [...groupCalls.history];
    state.groupCallRecords = [...finishedGroupCalls.values(), ...Array.from(groupCalls.active.values(), (call) => ({
      kind: 'group', callId: call.callId, channel: call.channel, fromId: call.fromId, withVideo: call.withVideo,
      createdAt: call.createdAt, answeredAt: call.answeredAt, state: call.answeredAt ? 'active' : 'ringing',
    }))];
  }
  return state;
}

function loadPersistedState() {
  const state = loadAppState('chat_state_v1');
  if (!state || typeof state !== 'object') return;
  try {
    if (Array.isArray(state.generalHistory)) generalHistory.push(...state.generalHistory.slice(-MAX_HISTORY));
    if (Array.isArray(state.dmHistory)) for (const [k, v] of state.dmHistory) if (typeof k === 'string' && Array.isArray(v)) dmHistory.set(k, v.slice(-MAX_HISTORY));
    if (Array.isArray(state.rooms)) for (const r of state.rooms) if (r?.id && r?.name) { rooms.set(r.id, { id: r.id, name: r.name, createdBy: r.createdBy || '', time: r.time || 0 }); roomHistory.set(r.id, []); }
    if (Array.isArray(state.roomHistory)) for (const [k, v] of state.roomHistory) if (typeof k === 'string' && Array.isArray(v)) roomHistory.set(k, v.slice(-MAX_HISTORY));
    if (Array.isArray(state.groups)) for (const g of state.groups) if (g?.id && g?.name) { groups.set(g.id, { id: g.id, name: g.name, createdBy: g.createdBy || '', time: g.time || 0, members: new Set(Array.isArray(g.members) ? g.members : []) }); groupHistory.set(g.id, []); }
    if (Array.isArray(state.groupHistory)) for (const [k, v] of state.groupHistory) if (typeof k === 'string' && Array.isArray(v)) groupHistory.set(k, v.slice(-MAX_HISTORY));
    if (Array.isArray(state.callSessions)) for (const [k, v] of state.callSessions) if (typeof k === 'string' && v && typeof v === 'object') callSessions.set(k, v);
    if (Array.isArray(state.callHistory)) for (const [k, v] of state.callHistory) if (typeof k === 'string' && Array.isArray(v)) callHistory.set(k, v.slice(-MAX_CALL_HISTORY));
    if (usingMysql) for (const [id, history] of state.groupCallHistory) groupCalls.history.set(id, history);
  } catch (error) {
    if (usingMysql) throw error;
    // Keep the existing SQLite recovery behavior for invalid saved snapshots.
  }
}

function scheduleStateSave() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    if (usingMysql) void persistMysqlState();
    else flushSqliteState();
  }, 250);
  saveTimer.unref?.();
}

function flushSqliteState() {
  try {
    saveAppState('chat_state_v1', serializeState());
    clearTimeout(saveTimer);
    saveTimer = null;
    return true;
  } catch (error) {
    console.error('Could not save SQLite chat state:', error.message);
    return false;
  }
}

async function persistMysqlState() {
  clearTimeout(saveTimer);
  saveTimer = null;
  try {
    await saveAppState('chat_state_v1', serializeState());
  } catch (error) {
    console.error('MySQL chat transaction failed. Stopping Chatterbox:', error.message);
    process.exit(1);
  }
}

async function persistMutation() {
  if (usingMysql) await persistMysqlState();
  else scheduleStateSave();
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

export function cleanText(value, max) {
  if (typeof value !== 'string') return '';
  return value
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, max);
}

function securityHeaders(extra = {}) {
  return {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'X-Frame-Options': 'DENY',
    'Permissions-Policy': 'camera=(self), microphone=(self), geolocation=()',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Resource-Policy': 'same-origin',
    ...(USE_HTTPS ? { 'Strict-Transport-Security': 'max-age=31536000; includeSubDomains' } : {}),
    ...extra,
  };
}

function send(res, status, body, headers = {}) {
  res.writeHead(status, securityHeaders(headers));
  res.end(typeof body === 'string' ? body : JSON.stringify(body));
}

function summarizeDevice(ua) {
  const value = cleanText(ua, 240);
  if (!value) return 'Unknown device';
  let os = 'Unknown OS';
  if (/Windows/i.test(value)) os = 'Windows';
  else if (/Android/i.test(value)) os = 'Android';
  else if (/iPhone|iPad|iPod/i.test(value)) os = 'iOS';
  else if (/Mac OS X|Macintosh/i.test(value)) os = 'macOS';
  else if (/Linux/i.test(value)) os = 'Linux';

  let browser = 'Browser';
  if (/Edg\//.test(value)) browser = 'Edge';
  else if (/OPR\//.test(value) || /Opera/.test(value)) browser = 'Opera';
  else if (/Chrome\//.test(value) && !/Edg\//.test(value)) browser = 'Chrome';
  else if (/Firefox\//.test(value)) browser = 'Firefox';
  else if (/Safari\//.test(value) && !/Chrome\//.test(value)) browser = 'Safari';

  return cleanText(`${browser} on ${os}`, MAX_DEVICE);
}

function clientIp(req) {
  const forwarded = typeof req.headers['x-forwarded-for'] === 'string' ? req.headers['x-forwarded-for'] : '';
  const raw = forwarded.split(',')[0].trim() || req.socket?.remoteAddress || '';
  const value = raw.startsWith('::ffff:') ? raw.slice(7) : raw;
  return cleanText(value || 'Unknown IP', 80);
}

function buildCredentials(ip, device) {
  return cleanText(`${ip || 'Unknown IP'} | ${device || 'Unknown device'}`, 180);
}

function rememberUser(userId, profile = {}) {
  if (!userId) return;
  const prev = knownUsers.get(userId) || {};
  const next = typeof profile === 'string' ? { name: profile } : (profile || {});
  const name = cleanText(next.name, MAX_NAME) || prev.name || 'Anonymous';
  const fullName = cleanText(next.fullName, MAX_FULL_NAME) || prev.fullName || '';
  const ip = cleanText(next.ip, 80) || prev.ip || '';
  const device = cleanText(next.device, MAX_DEVICE) || prev.device || '';
  const credentials = '';
  const registered = lookupUser(userId);
  knownUsers.set(userId, { name: registered?.name || name, fullName: '', ip: '', device: '', credentials });
}

function userProfile(userId) {
  return knownUsers.get(userId) || {
    name: 'Unknown device',
    fullName: '',
    ip: '',
    device: '',
    credentials: '',
  };
}

function userName(userId) {
  return userProfile(userId).name || 'Unknown device';
}

function onlineUsers() {
  const seen = new Map();
  for (const client of clients.values()) {
    const profile = userProfile(client.userId);
    seen.set(client.userId, {
      id: client.userId,
      name: profile.name || client.name || 'Anonymous',
      fullName: profile.fullName || '',
      credentials: '',
    });
  }
  return [...seen.values()].sort((a, b) => a.name.localeCompare(b.name));
}

function friendsFor(userId) {
  const online = new Set([...clients.values()].map((client) => client.userId));
  return friendsOf(userId).map((friend) => ({
    id: friend.user_id,
    name: friend.name,
    username: friend.username,
    online: online.has(friend.user_id),
  }));
}

function sendFriendsTo(userId) {
  writeToUser(userId, 'friends', { friends: friendsFor(userId) });
}

function refreshFriendsFor(userIds) {
  const seen = new Set();
  for (const id of userIds) {
    if (!id || seen.has(id)) continue;
    seen.add(id);
    sendFriendsTo(id);
  }
}

function refreshAllFriends() {
  refreshFriendsFor([...clients.values()].map((client) => client.userId));
}

function nameTakenBy(name, userId) {
  const key = String(name || '').trim().toLowerCase();
  if (!key) return false;
  for (const client of clients.values()) {
    if (!client.userId || client.userId === userId) continue;
    const other = userProfile(client.userId).name || client.name || '';
    if (other.trim().toLowerCase() === key) return true;
  }
  return false;
}

function liveClient(client) {
  if (client.res.writableEnded) return false;
  if (client.expiresAt <= Date.now() || !sessionActive(client.sessionId)) { client.res.end(); return false; }
  if(client.res.writableLength > 1024*1024) { client.res.destroy(); return false; }
  return true;
}
function broadcast(event, data) {
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const client of clients.values()) if (liveClient(client)) client.res.write(payload);
}

/* ---------- Conversations (general, DMs, groups) ---------- */

function dmChannelId(userA, userB) {
  return `dm:${[userA, userB].sort().map(encodeURIComponent).join(':')}`;
}

function parseChannel(raw) {
  const value = typeof raw === 'string' ? raw.trim() : '';
  if (!value || value === 'general') return { type: 'general', id: 'general' };

  if (value.startsWith('dm:')) {
    const parts = value.slice(3).split(':');
    if (parts.length !== 2) return null;
    let userA;
    let userB;
    try {
      userA = decodeURIComponent(parts[0]);
      userB = decodeURIComponent(parts[1]);
    } catch {
      return null;
    }
    if (!userA || !userB || userA === userB || !lookupUser(userA)?.username || !lookupUser(userB)?.username) return null;
    return { type: 'dm', id: dmChannelId(userA, userB), users: [userA, userB].sort() };
  }

  if (value.startsWith('group:')) {
    const group = groups.get(value.slice(6));
    if (!group) return null;
    return { type: 'group', id: `group:${group.id}`, group };
  }

  if (value.startsWith('room:')) {
    const room = rooms.get(value.slice(5));
    if (!room) return null;
    return { type: 'room', id: `room:${room.id}`, room };
  }

  return null;
}

function channelIdFor(info) {
  if (info.type === 'general') return 'general';
  if (info.type === 'dm') return dmChannelId(info.users[0], info.users[1]);
  if (info.type === 'room') return `room:${info.room.id}`;
  return `group:${info.group.id}`;
}

function canAccess(info, userId) {
  if (!info) return false;
  if (info.type === 'general' || info.type === 'room') return true;
  if (!userId) return false;
  if (info.type === 'dm') return info.users.includes(userId);
  return info.group.members.has(userId);
}

function channelHistory(info) {
  if (info.type === 'general') return generalHistory;

  if (info.type === 'dm') {
    const key = channelIdFor(info);
    if (!dmHistory.has(key) && dmHistory.size>=5000) throw Object.assign(new Error('Conversation capacity reached'),{status:429});
    if (!dmHistory.has(key)) dmHistory.set(key, []);
    return dmHistory.get(key);
  }

  if (info.type === 'room') {
    if (!roomHistory.has(info.room.id)) roomHistory.set(info.room.id, []);
    return roomHistory.get(info.room.id);
  }

  if (!groupHistory.has(info.group.id)) groupHistory.set(info.group.id, []);
  return groupHistory.get(info.group.id);
}

function messageId() {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function cleanFilename(value) {
  const name = cleanText(typeof value === 'string' ? value : '', 140)
    .replace(/[\\/:*?"<>|]/g, '_')
    .replace(/^\.+/, '');
  return name || 'file';
}

function lastMessageTime(messages) {
  return messages.length ? messages[messages.length - 1].time : 0;
}

function findMessage(info, id) {
  if (!id) return null;
  return channelHistory(info).find((message) => message.id === id) || null;
}

function conversationsFor(userId) {
  const list = [
    {
      id: 'general',
      type: 'general',
      name: 'General',
      history: generalHistory,
      lastTime: lastMessageTime(generalHistory),
    },
  ];

  for (const [key, messages] of dmHistory) {
    const info = parseChannel(key);
    if (!info || info.type !== 'dm' || !info.users.includes(userId)) continue;
    const peerId = info.users[0] === userId ? info.users[1] : info.users[0];
    const peer = userProfile(peerId);
    list.push({
      id: key,
      type: 'dm',
      name: peer.name || userName(peerId),
      peerId,
      peerFullName: peer.fullName || '',
      peerCredentials: peer.credentials || '',
      online: [...clients.values()].some((client) => client.userId === peerId),
      history: messages,
      lastTime: lastMessageTime(messages),
    });
  }

  for (const room of rooms.values()) {
    const messages = roomHistory.get(room.id) || [];
    list.push({
      id: `room:${room.id}`,
      type: 'room',
      name: room.name,
      roomId: room.id,
      history: messages,
      lastTime: lastMessageTime(messages),
    });
  }

  for (const group of groups.values()) {
    if (!group.members.has(userId)) continue;
    const messages = groupHistory.get(group.id) || [];
    list.push({
      id: `group:${group.id}`,
      type: 'group',
      name: group.name,
      groupId: group.id,
      members: [...group.members].map((id) => ({ id, name: userName(id) })),
      call: groupCalls.forChannel(`group:${group.id}`),
      history: messages,
      lastTime: lastMessageTime(messages),
    });
  }

  return list.sort((a, b) => {
    if (a.id === 'general') return -1;
    if (b.id === 'general') return 1;
    return b.lastTime - a.lastTime;
  });
}

function writeToUser(userId, event, data) {
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const client of clients.values()) {
    if (liveClient(client) && client.userId === userId) client.res.write(payload);
  }
}

function sendConversationsTo(userId) {
  writeToUser(userId, 'conversations', { conversations: conversationsFor(userId) });
}

function refreshConversationsFor(userIds) {
  const seen = new Set();
  for (const id of userIds) {
    if (!id || seen.has(id)) continue;
    seen.add(id);
    sendConversationsTo(id);
  }
}

function refreshAllConversations() {
  const ids = new Set([...clients.values()].map((client) => client.userId));
  refreshConversationsFor(ids);
}

function deliverToChannel(info, event, data) {
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const client of clients.values()) {
    if (liveClient(client) && canAccess(info, client.userId)) client.res.write(payload);
  }
}

function publishMessage(info, message) {
  const history = channelHistory(info);
  const startsConversation = info.type === 'dm' && history.length === 0;
  history.push(message);
  const trimmed = history.length > MAX_HISTORY ? history.shift() : null;
  const announce = () => {
    if (trimmed?.kind === 'file') deleteFileRecord(trimmed.file?.id, usingMysql);
    deliverToChannel(info, 'message', message);
    if (startsConversation) refreshConversationsFor(info.users);
    return message;
  };
  if (usingMysql) return persistMysqlState().then(announce);
  if (message.kind === 'file' && !flushSqliteState()) {
    history.pop();
    if (trimmed) history.unshift(trimmed);
    return null;
  }
  if (message.kind !== 'file') scheduleStateSave();
  return announce();
}

/* ---------- Typing indicators ---------- */

function typingUsersFor(channel) {
  const entries = typing.get(channel);
  if (!entries) return [];
  const now = Date.now();
  const users = [];
  for (const [userId, expiresAt] of entries) {
    if (expiresAt <= now) {
      entries.delete(userId);
      continue;
    }
    users.push({ id: userId, name: userName(userId) });
  }
  if (entries.size === 0) typing.delete(channel);
  return users;
}

function broadcastTyping(channel) {
  const info = parseChannel(channel);
  if (!info) return;
  deliverToChannel(info, 'typing', { channel, users: typingUsersFor(channel) });
}

function setTyping(channel, userId, active) {
  let entries = typing.get(channel);
  if (active) {
    if (!entries) {
      entries = new Map();
      typing.set(channel, entries);
    }
    entries.set(userId, Date.now() + TYPING_TTL);
  } else if (entries) {
    entries.delete(userId);
    if (entries.size === 0) typing.delete(channel);
  }
}

function clearTypingForUser(userId) {
  for (const [channel, entries] of [...typing]) {
    if (!entries.has(userId)) continue;
    entries.delete(userId);
    if (entries.size === 0) typing.delete(channel);
    broadcastTyping(channel);
  }
}

/* ---------- Stored files ---------- */

function restoreFileIndex() {
  const histories = [
    ['general', generalHistory],
    ...dmHistory,
    ...Array.from(roomHistory, ([id, history]) => [`room:${id}`, history]),
    ...Array.from(groupHistory, ([id, history]) => [`group:${id}`, history]),
  ];
  for (const [channel, history] of histories) {
    for (const message of history) {
      const file = message?.file;
      if (message?.kind !== 'file' || message.deleted || file?.availability === 'missing' || typeof file?.id !== 'string' ||
          !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(file.id)) continue;
      const filePath = path.join(filesDir, file.id);
      const stat = fs.lstatSync(filePath, { throwIfNoEntry: false });
      if (!stat?.isFile() || stat.size !== file.size) continue;
      files.set(file.id, {
        id: file.id,
        name: cleanFilename(file.name),
        type: inlineFileTypes.has(file.type) ? file.type : 'application/octet-stream',
        size: stat.size,
        path: filePath,
        channel,
      });
    }
  }
}

function deleteFileRecord(fileId, keepBytes = false) {
  const record = files.get(fileId);
  if (!record) return;
  files.delete(fileId);
  if (!keepBytes) fs.unlink(record.path, () => {});
  return record;
}

function receiveFile(req, filePath) {
  return new Promise((resolve, reject) => {
    const out = fs.createWriteStream(filePath);
    let size = 0;
    let settled = false;

    const fail = (error) => {
      if (settled) return;
      settled = true;
      req.unpipe(out);
      out.destroy();
      reject(error);
    };

    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_FILE_BYTES) {
        fail(Object.assign(new Error(`File is larger than ${MAX_FILE_MB} MB`), { status: 413 }));
      }
    });
    req.on('aborted', () => fail(Object.assign(new Error('Upload aborted'), { status: 400 })));
    req.on('error', fail);
    out.on('error', fail);
    out.on('finish', () => {
      if (settled) return;
      settled = true;
      resolve(size);
    });

    req.pipe(out);
  });
}

let activeUploads=0;
async function handleFileUpload(req, res) {
  if(activeUploads>=4 || files.size>=1000 || [...files.values()].reduce((sum,file)=>sum+file.size,0)>=1024*1024*1024) { req.resume(); return send(res,429,{error:'File storage or transfer capacity reached.'}); }
  activeUploads++;
  try { return await receiveAuthorizedFile(req,res); } finally { activeUploads--; }
}
async function receiveAuthorizedFile(req, res) {
  const url = new URL(req.url, 'http://localhost');
  const userId = req.auth.id;
  const senderName = req.auth.name;
  const filename = cleanFilename(url.searchParams.get('filename'));
  let type = 'application/octet-stream';
  const caption = cleanText(url.searchParams.get('caption'), MAX_TEXT);
  const info = parseChannel(url.searchParams.get('channel'));

  if (!userId) return send(res, 400, { error: 'Missing sender id' });
  if (!info) return send(res, 400, { error: 'Unknown conversation' });
  if (!canAccess(info, userId)) return send(res, 403, { error: 'You are not part of this conversation' });

  const declared = Number(req.headers['content-length']);
  if (Number.isFinite(declared) && declared > MAX_FILE_BYTES) {
    req.resume();
    return send(res, 413, { error: `File is larger than ${MAX_FILE_MB} MB` });
  }

  rememberUser(userId, { name: senderName });

  const fileId = randomUUID();
  const filePath = path.join(filesDir, fileId);
  let size;
  try {
    size = await receiveFile(req, filePath);
  } catch (error) {
    fs.unlink(filePath, () => {});
    return send(res, error.status || 400, { error: error.message });
  }

  if (!size) {
    fs.unlink(filePath, () => {});
    return send(res, 400, { error: 'File is empty' });
  }

  if (!await validateSession(req.auth.sessionId)) {
    fs.unlink(filePath, () => {});
    return send(res, 401, { error: 'Please log in.' });
  }
  if (!canAccess(parseChannel(channelIdFor(info)), userId)) {
    fs.unlink(filePath, () => {});
    return send(res, 403, { error: 'You are not part of this conversation' });
  }
  const header = Buffer.alloc(12);
  const fd=fs.openSync(filePath,'r'); try { fs.readSync(fd,header,0,12,0); } finally { fs.closeSync(fd); }
  if(header.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) type='image/png';
  else if(header[0]===255 && header[1]===216 && header[2]===255) type='image/jpeg';
  else if(/^GIF8[79]a/.test(header.toString('ascii'))) type='image/gif';
  else if(header.toString('ascii',0,4)==='RIFF' && header.toString('ascii',8,12)==='WEBP') type='image/webp';
  const channel = channelIdFor(info);
  const file = { id: fileId, name: filename, type, size };
  const message = {
    id: messageId(),
    userId,
    name: senderName,
    text: caption || filename,
    time: Date.now(),
    channel,
    kind: 'file',
    file,
    replyTo: buildReplyPreview(info, url.searchParams.get('reply'), userId),
    readBy: [],
  };

  files.set(fileId, { ...file, path: filePath, channel });
  if (!await publishMessage(info, message)) {
    deleteFileRecord(fileId);
    return send(res, 500, { error: 'Could not save the attachment.' });
  }
  send(res, 200, { ok: true, message });
}

function contentDisposition(name, inline) {
  const fallback = name.replace(/[^\x20-\x7E]/g, '_').replace(/["\\]/g, '_') || 'file';
  const mode = inline ? 'inline' : 'attachment';
  return `${mode}; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

function handleFileDownload(req, res, fileId) {
  const url = new URL(req.url, 'http://localhost');
  const userId = req.auth.id;
  const record = files.get(fileId);
  if (!record) return send(res, 404, { error: 'File not found' });

  const info = parseChannel(record.channel);
  if (!info) return send(res, 404, { error: 'File not found' });
  if (info.type !== 'general' && (!userId || !canAccess(info, userId))) {
    return send(res, 403, { error: 'You are not part of this conversation' });
  }

  const inline = url.searchParams.get('inline') === '1' && inlineFileTypes.has(record.type);
  res.writeHead(200, {
    'Content-Type': record.type || 'application/octet-stream',
    'Content-Security-Policy': 'sandbox',
    'Content-Length': record.size,
    'Content-Disposition': contentDisposition(record.name, inline),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });

  const stream = fs.createReadStream(record.path);
  stream.on('error', () => {
    if (res.headersSent) res.destroy();
    else send(res, 500, { error: 'Could not read file' });
  });
  stream.pipe(res);
}

/* ---------- Static files ---------- */

function serveStatic(req, res, pathname) {
  const relative = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  const ext = path.extname(relative).toLowerCase();
  const headers = {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Cache-Control': relative === 'index.html' ? 'no-cache' : 'public, max-age=3600, no-transform',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'X-Frame-Options': 'DENY',
    'Permissions-Policy': 'camera=(self), microphone=(self), geolocation=()',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Resource-Policy': 'same-origin',
    ...(USE_HTTPS ? { 'Strict-Transport-Security': 'max-age=31536000; includeSubDomains' } : {}),
  };
  if (relative === 'index.html' || ext === '.html') {
    headers['Content-Security-Policy'] = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' data: blob: https:; media-src 'self' blob:; connect-src 'self' https: wss: ws:; frame-ancestors 'none'; base-uri 'self'; object-src 'none'";
  }
  if (isSea) {
    try {
      const data = sea.getRawAsset(relative);
      res.writeHead(200, headers);
      return res.end(Buffer.from(data));
    } catch {
      if (relative === 'index.html') return send(res, 500, { error: 'App asset missing' });
      return send(res, 404, { error: 'Not found' });
    }
  }
  const filePath = path.resolve(publicDir, relative);
  if (filePath !== publicDir && !filePath.startsWith(publicDir + path.sep)) {
    return send(res, 403, { error: 'Forbidden' });
  }
  fs.readFile(filePath, (err, data) => {
    if (err) return send(res, 404, { error: 'Not found' });
    res.writeHead(200, headers);
    res.end(data);
  });
}

function handleEvents(req, res) {
  if ([...clients.values()].filter(c=>c.userId===req.auth.id && !c.res.writableEnded).length >= 8) return send(res,429,{error:'Too many open connections.'});
  const url = new URL(req.url, 'http://localhost');
  const userId = req.auth.id;
  const name = req.auth.name;
  const fullName = '';
  const ip = clientIp(req);
  const device = summarizeDevice(req.headers['user-agent']);
  const credentials = buildCredentials(ip, device);

  if (nameTakenBy(name, userId)) {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'Access-Control-Allow-Origin': process.env.CORS_ORIGIN || '*',
    });
    res.write(`event: name-taken\ndata: ${JSON.stringify({ name })}\n\n`);
    res.end();
    return;
  }

  rememberUser(userId, { name, fullName, ip, device, credentials });

  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write('retry: 2000\n\n');

  const connectionId = nextConnectionId++;
  clients.set(connectionId, { res, userId, name, fullName, sessionId: req.auth.sessionId, expiresAt: req.auth.expiresAt });
  groupCalls.reconnect(req.auth, connectionId);
  const init = {
    connectionId,
    conversations: conversationsFor(userId),
    users: onlineUsers(),
    friends: friendsFor(userId),
    mentions: mentionsFor(userId),
    calls: callsFor(userId),
    callActivity: callActivityFor(userId),
    config: {
      maxFileMB: MAX_FILE_MB,
      maxText: MAX_TEXT,
      maxName: MAX_NAME,
      maxFullName: MAX_FULL_NAME,
      maxGroupName: MAX_GROUP_NAME,
      stunPort: process.env.STUN_PORT === '0' ? 0 : STUN_PORT,
      maxGroupCallParticipants: groupCalls.maxParticipants,
    },
  };
  res.write(`event: init\ndata: ${JSON.stringify(init)}\n\n`);
  broadcast('presence', { users: onlineUsers() });
  refreshAllFriends();
  refreshAllConversations();

  req.on('close', () => {
    clients.delete(connectionId);
    groupCalls.disconnect(connectionId);
    clearTypingForUser(userId);
    broadcast('presence', { users: onlineUsers() });
    broadcastCallActivity();
    refreshAllFriends();
    refreshAllConversations();
  });
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject(Object.assign(new Error('Payload too large'), { status: 413 }));
        chunks.length = 0;
        req.resume();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (size > MAX_BODY) return;
      try {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
        if (!body || typeof body !== 'object' || Array.isArray(body)) {
          return reject(Object.assign(new Error('Expected a JSON object'), { status: 400 }));
        }
        resolve(body);
      } catch {
        reject(Object.assign(new Error('Invalid JSON'), { status: 400 }));
      }
    });
    req.on('aborted', () => reject(Object.assign(new Error('Request aborted'), {status:400})));
    req.on('error', reject);
  });
}

async function readBodyOrFail(req, res) {
  try {
    return { body: await readJson(req) };
  } catch (err) {
    send(res, err.status || 400, { error: err.message });
    return { error: true };
  }
}

function buildReplyPreview(info, rawId, authorId) {
  const original = findMessage(info, cleanText(rawId, 64));
  if (!original || original.userId === authorId) return null;
  return {
    id: original.id,
    userId: original.userId,
    name: original.name,
    text: (original.kind === 'file' ? original.file?.name : original.text || '').slice(0, 140),
  };
}

function mentionCandidates(info) {
  if (info.type === 'dm') return new Set(info.users);
  if (info.type === 'group') return new Set(info.group.members);
  return new Set(knownUsers.keys());
}

function normalizeMentions(info, raw, authorId) {
  if (!Array.isArray(raw)) return [];
  const allowed = mentionCandidates(info);
  const result = [];
  for (const value of raw.slice(0, 20)) {
    const id = cleanText(value, 64);
    if (!id || id === authorId || result.includes(id) || !allowed.has(id)) continue;
    result.push(id);
  }
  return result;
}

function mentionsFor(userId) {
  if (!userId) return [];
  const found = [];
  for (const conversation of conversationsFor(userId)) {
    for (const message of conversation.history) {
      if (!Array.isArray(message.mentions) || !message.mentions.includes(userId)) continue;
      found.push({
        channel: conversation.id,
        messageId: message.id,
        name: message.name,
        preview: (message.kind === 'file' ? message.file?.name : message.text || '').slice(0, 140),
        time: message.time,
      });
    }
  }
  return found.sort((a, b) => b.time - a.time).slice(0, 50);
}

async function handleSend(req, res) {
  const { body, error } = await readBodyOrFail(req, res);
  if (error) return;

  const userId = req.auth.id;
  const name = req.auth.name;
  const text = cleanText(body.text, MAX_TEXT);
  if (!userId) return send(res, 400, { error: 'Missing sender id' });
  if (!text) return send(res, 400, { error: 'Message is empty' });

  const info = parseChannel(body.channel);
  if (!info) return send(res, 400, { error: 'Unknown conversation' });
  if (!canAccess(info, userId)) return send(res, 403, { error: 'You are not part of this conversation' });

  rememberUser(userId, { name });

  const message = {
    id: messageId(),
    userId,
    name,
    text,
    time: Date.now(),
    channel: channelIdFor(info),
    replyTo: buildReplyPreview(info, body.replyTo, userId),
    mentions: normalizeMentions(info, body.mentions, userId),
    readBy: [],
  };

  await publishMessage(info, message);
  send(res, 200, { ok: true, message });
}

async function handleEdit(req, res) {
  const { body, error } = await readBodyOrFail(req, res);
  if (error) return;

  const userId = req.auth.id;
  const text = cleanText(body.text, MAX_TEXT);
  const info = parseChannel(body.channel);
  if (!userId) return send(res, 400, { error: 'Missing sender id' });
  if (!text) return send(res, 400, { error: 'Message is empty' });
  if (!info) return send(res, 400, { error: 'Unknown conversation' });
  if (!canAccess(info, userId)) return send(res, 403, { error: 'You are not part of this conversation' });

  const message = findMessage(info, cleanText(body.messageId, 64));
  if (!message) return send(res, 404, { error: 'Message not found' });
  if (message.userId !== userId) return send(res, 403, { error: 'You can only edit your own messages' });
  if (message.kind === 'file') return send(res, 400, { error: 'Attachments cannot be edited' });
  if (message.kind === 'call') return send(res, 400, { error: 'Call details cannot be edited' });

  message.text = text;
  message.editedAt = Date.now();
  message.mentions = normalizeMentions(info, body.mentions, userId);
  rememberUser(userId, { name: message.name });
  await persistMutation();
  deliverToChannel(info, 'message', message);
  send(res, 200, { ok: true, message });
}

async function handleDelete(req, res) {
  const { body, error } = await readBodyOrFail(req, res);
  if (error) return;

  const userId = req.auth.id;
  const info = parseChannel(body.channel);
  if (!userId) return send(res, 400, { error: 'Missing sender id' });
  if (!info) return send(res, 400, { error: 'Unknown conversation' });
  if (!canAccess(info, userId)) return send(res, 403, { error: 'You are not part of this conversation' });

  const id = cleanText(body.messageId, 64);
  const history = channelHistory(info);
  const index = history.findIndex((message) => message.id === id);
  if (index < 0) return send(res, 404, { error: 'Message not found' });

  const message = history[index];
  if (message.userId !== userId) return send(res, 403, { error: 'You can only delete your own messages' });
  if (message.kind === 'call') return send(res, 400, { error: 'Call details cannot be unsent' });
  if (message.deleted) return send(res, 200, { ok: true });

  const attachment = message.kind === 'file' && deleteFileRecord(message.file?.id, usingMysql);

  // Keep a tombstone so everyone sees that this message was unsent.
  message.deleted = true;
  message.deletedAt = Date.now();
  message.text = '';
  message.kind = 'deleted';
  message.file = null;
  message.replyTo = null;
  message.mentions = [];
  message.reactions = null;
  message.readBy = [];
  message.readTimes = undefined;
  message.pinnedAt = null;
  message.pinnedBy = null;

  await persistMutation();
  if (usingMysql && attachment) fs.unlink(attachment.path, (error) => {
    if (error && error.code !== 'ENOENT') console.warn('Could not remove an unsent attachment:', error.message);
  });
  deliverToChannel(info, 'message-delete', { channel: channelIdFor(info), id, name: message.name, userId });
  send(res, 200, { ok: true });
}

async function handleAddFriend(req, res) {
  const { body, error } = await readBodyOrFail(req, res);
  if (error) return;

  const userId = req.auth.id;
  const friendId = cleanText(body.friendId, 64);
  if (!userId) return send(res, 400, { error: 'Missing sender id' });
  if (!friendId) return send(res, 400, { error: 'Choose a user to add' });
  if (friendId === userId) return send(res, 400, { error: 'You cannot add yourself' });
  if (!lookupUser(friendId)?.username) return send(res, 404, { error: 'User not found' });

  await addFriend(userId, friendId);
  refreshFriendsFor([userId, friendId]);
  send(res, 200, { ok: true, friends: friendsFor(userId) });
}

async function handleRemoveFriend(req, res) {
  const { body, error } = await readBodyOrFail(req, res);
  if (error) return;

  const userId = req.auth.id;
  const friendId = cleanText(body.friendId, 64);
  if (!userId) return send(res, 400, { error: 'Missing sender id' });
  if (!friendId) return send(res, 400, { error: 'Choose a favorite to remove' });

  await removeFriend(userId, friendId);
  refreshFriendsFor([userId, friendId]);
  send(res, 200, { ok: true, friends: friendsFor(userId) });
}

async function handleCreateGroup(req, res) {
  const { body, error } = await readBodyOrFail(req, res);
  if (error) return;

  const ownerId = req.auth.id;
  const ownerName = req.auth.name;
  const name = cleanText(body.nameValue ?? body.groupName, MAX_GROUP_NAME);
  if (!ownerId) return send(res, 400, { error: 'Missing sender id' });
  if (!name) return send(res, 400, { error: 'Group needs a name' });

  if(groups.size>=1000) return send(res,429,{error:'Group capacity reached'});
  const members = new Set([ownerId]);
  const requested = Array.isArray(body.members) ? body.members : [];
  for (const memberId of requested.slice(0, MAX_GROUP_MEMBERS)) {
    const id = cleanText(memberId, 64);
    if (id && lookupUser(id)?.username) members.add(id);
  }
  if (members.size < 2) return send(res, 400, { error: 'Pick at least one other person' });

  rememberUser(ownerId, { name: ownerName });

  const group = {
    id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    name,
    members,
    createdBy: ownerId,
    time: Date.now(),
  };
  groups.set(group.id, group);
  groupHistory.set(group.id, []);
  await persistMutation();

  refreshConversationsFor(members);
  send(res, 200, { ok: true, group: { id: group.id, name: group.name, channel: `group:${group.id}` } });
}

async function handleLeaveGroup(req, res) {
  const { body, error } = await readBodyOrFail(req, res);
  if (error) return;

  const userId = req.auth.id;

  const info = parseChannel(body.channel);
  const group = info?.type === 'group'
    ? info.group
    : groups.get(cleanText(body.groupId, 64));
  if (!group) return send(res, 404, { error: 'Group not found' });
  if (!group.members.has(userId)) return send(res, 403, { error: 'You are not in this group' });

  groupCalls.leaveGroup(userId, `group:${group.id}`);
  group.members.delete(userId);
  const remaining = [...group.members];

  if (remaining.length === 0) {
    for (const message of groupHistory.get(group.id) || []) {
      if (message.kind === 'file' && message.file?.id) deleteFileRecord(message.file.id, usingMysql);
    }
    groupHistory.delete(group.id);
    groups.delete(group.id);
  }

  await persistMutation();
  send(res, 200, { ok: true });
  refreshConversationsFor([userId, ...remaining]);
  deliverToChannel({ type: 'group', id: `group:${group.id}`, group }, 'group-members', {
    channel: `group:${group.id}`,
    members: remaining.map((id) => ({ id, name: userName(id) })),
  });
  broadcastCallActivity();
}

async function handleCreateRoom(req, res) {
  const { body, error } = await readBodyOrFail(req, res);
  if (error) return;

  const userId = req.auth.id;
  const name = cleanText(body.name ?? body.roomName ?? body.nameValue, MAX_GROUP_NAME);
  if (!userId) return send(res, 400, { error: 'Missing sender id' });
  if (!name) return send(res, 400, { error: 'Room needs a name' });

  if(rooms.size>=1000) return send(res,429,{error:'Room capacity reached'});
  const room = {
    id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    name,
    createdBy: userId,
    time: Date.now(),
  };
  rooms.set(room.id, room);
  roomHistory.set(room.id, []);
  rememberUser(userId, { name: cleanText(body.displayName, MAX_NAME) });
  await persistMutation();
  refreshAllConversations();
  send(res, 200, { ok: true, room: { id: room.id, name: room.name, channel: `room:${room.id}` } });
}

async function handlePin(req, res) {
  const { body, error } = await readBodyOrFail(req, res);
  if (error) return;

  const userId = req.auth.id;
  const info = parseChannel(body.channel);
  if (!userId) return send(res, 400, { error: 'Missing sender id' });
  if (!info) return send(res, 400, { error: 'Unknown conversation' });
  if (!canAccess(info, userId)) return send(res, 403, { error: 'You are not part of this conversation' });

  const message = findMessage(info, cleanText(body.messageId, 64));
  if (!message) return send(res, 404, { error: 'Message not found' });

  if (body.action === 'remove') {
    message.pinnedAt = null;
    message.pinnedBy = null;
  } else {
    message.pinnedAt = Date.now();
    message.pinnedBy = userId;
  }

  await persistMutation();
  deliverToChannel(info, 'message', message);
  send(res, 200, { ok: true, message });
}

function searchableConversations(userId, channel) {
  if (channel) {
    const info = parseChannel(channel);
    if (!info || !canAccess(info, userId)) return [];
    const conversation = conversationsFor(userId).find((entry) => entry.id === channelIdFor(info));
    if (!conversation) return [];
    return [conversation];
  }
  return conversationsFor(userId);
}

function handleSearch(req, res) {
  const url = new URL(req.url, 'http://localhost');
  const userId = req.auth.id;
  const query = cleanText(url.searchParams.get('q'), 160).toLowerCase();
  const channel = cleanText(url.searchParams.get('channel'), 160);
  if (!query) return send(res, 200, { results: [], query: '' });

  const results = [];
  for (const conversation of searchableConversations(userId, channel)) {
    for (const message of conversation.history) {
      const haystack = [
        message.text,
        message.name,
        message.file?.name,
        message.replyTo?.text,
      ]
        .filter(Boolean)
        .join('\n')
        .toLowerCase();
      if (!haystack.includes(query)) continue;
      results.push({
        channel: conversation.id,
        channelName: conversation.name,
        channelType: conversation.type,
        messageId: message.id,
        userId: message.userId,
        name: message.name,
        text: message.kind === 'file' ? message.file?.name || '' : message.text || '',
        kind: message.kind || 'text',
        file: message.file || null,
        time: message.time,
      });
    }
  }

  results.sort((a, b) => b.time - a.time);
  send(res, 200, { results: results.slice(0, MAX_SEARCH_RESULTS), query, truncated: results.length > MAX_SEARCH_RESULTS });
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[char]);
}

function sendExport(res, body, type, filename) {
  res.writeHead(200, {
    'Content-Type': type,
    'Content-Disposition': contentDisposition(filename, false),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(body);
}

function handleExport(req, res) {
  const url = new URL(req.url, 'http://localhost');
  const userId = req.auth.id;
  const format = url.searchParams.get('format') === 'html' ? 'html' : 'json';
  const info = parseChannel(url.searchParams.get('channel'));
  if (!info) return send(res, 400, { error: 'Unknown conversation' });
  if (!canAccess(info, userId)) return send(res, 403, { error: 'You are not part of this conversation' });

  const conversation = conversationsFor(userId).find((entry) => entry.id === channelIdFor(info));
  if (!conversation) return send(res, 404, { error: 'Conversation not found' });

  const baseName = cleanFilename(conversation.name).replace(/\.[a-z0-9]{1,8}$/i, '') || 'conversation';
  const exportedAt = new Date().toISOString();
  const messages = conversation.history.map((message) => ({
    id: message.id,
    time: message.time,
    name: message.name,
    userId: message.userId,
    text: message.text,
    kind: message.kind || 'text',
    call: message.call || null,
    file: message.file || null,
    replyTo: message.replyTo || null,
    mentions: message.mentions || [],
    reactions: message.reactions || null,
    editedAt: message.editedAt || null,
    pinnedAt: message.pinnedAt || null,
  }));

  if (format === 'json') {
    const payload = {
      conversation: { id: conversation.id, name: conversation.name, type: conversation.type },
      exportedAt,
      messages,
    };
    return sendExport(
      res,
      JSON.stringify(payload, null, 2),
      'application/json; charset=utf-8',
      `${baseName}.json`,
    );
  }

  const rows = messages
    .map((message) => {
      const when = new Date(message.time).toLocaleString();
      const text = message.kind === 'file'
        ? `Attachment: ${message.file?.name || 'file'}`
        : message.text || '';
      return `<article><header><strong>${escapeHtml(message.name)}</strong><time>${escapeHtml(when)}</time></header><p>${escapeHtml(text).replace(/\n/g, '<br>')}</p>${message.pinnedAt ? '<small>Pinned</small>' : ''}</article>`;
    })
    .join('\n');

  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(conversation.name)} - Chatterbox export</title>
<style>
  body{font:16px/1.5 system-ui,sans-serif;max-width:760px;margin:40px auto;padding:0 20px;color:#1f2937;background:#fff}
  h1{font-size:1.6rem;margin-bottom:.25rem}
  .meta{color:#6b7280;margin-top:0}
  article{padding:14px 0;border-bottom:1px solid #e5e7eb}
  header{display:flex;justify-content:space-between;gap:16px;align-items:baseline}
  time{color:#6b7280;font-size:.8rem;white-space:nowrap}
  p{margin:.4rem 0;white-space:normal;overflow-wrap:anywhere}
  small{color:#7c5c12;background:#fef3c7;padding:2px 6px;border-radius:999px}
</style>
</head>
<body>
<h1>${escapeHtml(conversation.name)}</h1>
<p class="meta">Chatterbox export · ${escapeHtml(exportedAt)} · ${messages.length} messages</p>
${rows}
</body>
</html>`;

  return sendExport(res, html, 'text/html; charset=utf-8', `${baseName}.html`);
}

/* ---------- Reactions, read receipts ---------- */

async function handleReactions(req, res) {
  const { body, error } = await readBodyOrFail(req, res);
  if (error) return;

  const userId = req.auth.id;
  const emoji = cleanText(body.emoji, 24);
  if (!ALLOWED_REACTIONS.has(emoji)) return send(res, 400, { error: 'Unsupported reaction' });
  const action = body.action === 'remove' ? 'remove' : 'add';
  const info = parseChannel(body.channel);

  if (!userId || !emoji) return send(res, 400, { error: 'Missing required fields' });
  if (!info) return send(res, 400, { error: 'Unknown conversation' });
  if (!canAccess(info, userId)) return send(res, 403, { error: 'You are not part of this conversation' });

  const message = findMessage(info, cleanText(body.messageId, 64));
  if (!message) return send(res, 404, { error: 'Message not found' });

  message.reactions = message.reactions || {};
  const list = Object.hasOwn(message.reactions, emoji) && Array.isArray(message.reactions[emoji])
    ? message.reactions[emoji] : [];
  if (action === 'add') {
    if (!list.includes(userId)) list.push(userId);
  }
  const next = action === 'add' ? list : list.filter((id) => id !== userId);
  if (next.length) message.reactions[emoji] = next;
  else delete message.reactions[emoji];
  if (Object.keys(message.reactions).length === 0) delete message.reactions;

  await persistMutation();
  deliverToChannel(info, 'message', message);
  send(res, 200, { ok: true, message });
}

async function handleReadReceipt(req, res) {
  const { body, error } = await readBodyOrFail(req, res);
  if (error) return;

  const userId = req.auth.id;
  const messageIdValue = cleanText(body.messageId, 64);
  const info = parseChannel(body.channel);
  if (!userId || !messageIdValue) return send(res, 400, { error: 'Missing required fields' });
  if (!info) return send(res, 400, { error: 'Unknown conversation' });
  if (!canAccess(info, userId)) return send(res, 403, { error: 'You are not part of this conversation' });

  const message = findMessage(info, messageIdValue);
  if (!message) return send(res, 404, { error: 'Message not found' });

  message.readBy = message.readBy || [];
  if (!message.readBy.includes(userId)) {
    message.readBy.push(userId);
    if (usingMysql) (message.readTimes ??= {})[userId] = Date.now();
    await persistMutation();
    deliverToChannel(info, 'read-receipt', { channel: channelIdFor(info), messageId: messageIdValue, userId });
  }
  send(res, 200, { ok: true });
}

async function handleTyping(req, res) {
  const { body, error } = await readBodyOrFail(req, res);
  if (error) return;

  const userId = req.auth.id;
  const info = parseChannel(body.channel);
  if (!userId) return send(res, 400, { error: 'Missing user id' });
  if (!info) return send(res, 400, { error: 'Unknown conversation' });
  if (!canAccess(info, userId)) return send(res, 403, { error: 'You are not part of this conversation' });

  const channel = channelIdFor(info);
  setTyping(channel, userId, body.type !== 'stop');
  broadcastTyping(channel);
  send(res, 200, { ok: true });
}

/* ---------- Call signalling (WebRTC) ---------- */

const SIGNAL_TYPES = new Set(['offer', 'answer', 'ice', 'hangup', 'decline', 'busy']);
const ALLOWED_REACTIONS = new Set(['👍', '❤️', '😂', '😮', '😢', '🎉', '🔥', '👀', '✅', '🙏']);

function callsFor(userId) {
  const entries = callHistory.get(userId) || [];
  return entries
    .map((callId) => callSessions.get(callId))
    .filter((record) => record && (record.fromId === userId || record.toId === userId))
    .map((record) => ({
      callId: record.callId,
      direction: record.fromId === userId ? 'outgoing' : 'incoming',
      peerId: record.fromId === userId ? record.toId : record.fromId,
      peerName: record.fromId === userId ? record.toName : record.fromName,
      withVideo: record.withVideo,
      state: record.state,
      createdAt: record.createdAt,
      answeredAt: record.answeredAt,
      endedAt: record.endedAt,
      duration: record.duration,
    }))
    .concat(groupCalls.historyFor(userId))
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, MAX_CALL_HISTORY);
}

function rememberCallFor(userId, callId) {
  if (!userId || !callId) return;
  let ids = callHistory.get(userId);
  if (!ids) {
    ids = [];
    callHistory.set(userId, ids);
  }
  if (!ids.includes(callId)) ids.unshift(callId);
  while (ids.length > MAX_CALL_HISTORY) ids.pop();
}

function refreshCallsFor(record) {
  for (const userId of new Set([record.fromId, record.toId])) {
    writeToUser(userId, 'calls', { calls: callsFor(userId) });
  }
}

function formatCallSummaryDuration(seconds) {
  const total = Math.max(0, Number(seconds) || 0);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

function publishCallMessage(call) {
  if (!call?.fromId || !call.channel) return null;
  const mode = call.withVideo ? 'Video call' : 'Voice call';
  let text;
  if (call.kind === 'group') {
    text = `${mode} ${call.answeredAt ? 'ended' : 'ended with no answer'}`;
  } else if (call.state === 'declined') {
    text = `${mode} declined`;
  } else if (call.state === 'busy') {
    text = `${mode} · busy`;
  } else if (!call.answeredAt) {
    text = `${mode} · no answer`;
  } else {
    text = `${mode} · ${formatCallSummaryDuration(call.duration)}`;
  }
  const info = parseChannel(call.channel);
  if (!info || !canAccess(info, call.fromId)) return null;
  const message = {
    id: messageId(),
    userId: call.fromId,
    name: call.fromName || userName(call.fromId),
    text,
    kind: 'call',
    call: {
      callId: call.callId,
      kind: call.kind || 'direct',
      fromId: call.fromId,
      toId: call.toId || null,
      withVideo: Boolean(call.withVideo),
      state: call.state || (call.answeredAt ? 'ended' : 'missed'),
      createdAt: call.createdAt || 0,
      answeredAt: call.answeredAt || 0,
      endedAt: call.endedAt || Date.now(),
      duration: call.duration || 0,
    },
    time: call.endedAt || Date.now(),
    readBy: [],
  };
  return publishMessage(info, message);
}

function directCallActivityFor(userId) {
  for (const record of callSessions.values()) {
    if (record.endedAt || (record.fromId !== userId && record.toId !== userId)) continue;
    return {
      status: record.state === 'active' ? 'active' : 'ringing',
      kind: 'direct',
      withVideo: Boolean(record.withVideo),
      since: record.answeredAt || record.createdAt,
    };
  }
  return null;
}

function groupCallActivityFor(userId) {
  for (const call of groupCalls.active.values()) {
    const participant = call.participants.get(userId);
    if (!participant) continue;
    return {
      status: 'active',
      kind: 'group',
      withVideo: Boolean(call.withVideo),
      since: participant.joinedAt,
      channel: call.channel,
    };
  }
  return null;
}

function callActivityFor(viewerId) {
  const result = {};
  if (!viewerId) return result;
  const candidates = new Set();
  for (const group of groups.values()) {
    if (!group.members.has(viewerId)) continue;
    for (const id of group.members) if (id !== viewerId) candidates.add(id);
  }
  for (const record of callSessions.values()) {
    if (record.endedAt) continue;
    if (record.fromId === viewerId) candidates.add(record.toId);
    else if (record.toId === viewerId) candidates.add(record.fromId);
  }
  for (const id of candidates) {
    const activity = groupCallActivityFor(id) || directCallActivityFor(id);
    if (activity) result[id] = activity;
  }
  return result;
}

function broadcastCallActivity() {
  const seen = new Set();
  for (const client of clients.values()) {
    if (!liveClient(client) || seen.has(client.userId)) continue;
    seen.add(client.userId);
    writeToUser(client.userId, 'call-activity', { users: callActivityFor(client.userId) });
  }
}

function finishCallRecord(callId, type) {
  const record = callSessions.get(callId);
  if (!record || record.endedAt) return null;
  record.endedAt = Date.now();
  record.duration = Math.max(0, Math.round((record.endedAt - (record.answeredAt || record.createdAt)) / 1000));
  record.state = type === 'decline' ? 'declined' : type === 'busy' ? 'busy' : 'ended';
  rememberCallFor(record.fromId, record.callId);
  rememberCallFor(record.toId, record.callId);
  refreshCallsFor(record);
  publishCallMessage({
    ...record,
    kind: 'direct',
    channel: dmChannelId(record.fromId, record.toId),
    state: record.state === 'ended' && !record.answeredAt ? 'missed' : record.state,
  });
  scheduleStateSave();
  broadcastCallActivity();
  return record;
}

function trackCallSignal(type, { fromId, fromName, toId, callId, data }) {
  if (type === 'ice') return;
  const existing = callSessions.get(callId);

  if (type === 'offer') {
    if (existing) return;
    const record = {
      callId,
      fromId,
      fromName,
      toId,
      toName: userName(toId),
      withVideo: Boolean(data && /m=video/.test(data.sdp || '')),
      state: 'ringing',
      createdAt: Date.now(),
      answeredAt: 0,
      endedAt: 0,
      duration: 0,
    };
    callSessions.set(callId, record);
    scheduleStateSave();
    broadcastCallActivity();
    return;
  }

  if (!existing) return;
  if (type === 'answer') {
    if (existing.state !== 'ringing') return;
    existing.state = 'active';
    existing.answeredAt = Date.now();
    scheduleStateSave();
    broadcastCallActivity();
    return;
  }

  if (type === 'hangup' || type === 'decline' || type === 'busy') finishCallRecord(callId, type);
}

async function handleSignal(req, res) {
  const { body, error } = await readBodyOrFail(req, res);
  if (error) return;

  const fromId = req.auth.id;
  const fromName = req.auth.name;
  const toId = cleanText(body.toId, 64);
  const callId = cleanText(body.callId, 64);
  const type = cleanText(body.type, 16);

  if (!fromId || !toId) return send(res, 400, { error: 'Missing caller or recipient id' });
  if (!callId) return send(res, 400, { error: 'Missing call id' });
  if (!SIGNAL_TYPES.has(type)) return send(res, 400, { error: 'Unknown signal type' });

  if (fromId === toId || !lookupUser(toId)?.username) return send(res,400,{error:'Invalid call recipient'});
  const record = callSessions.get(callId);
  if (record && !((record.fromId===fromId && record.toId===toId) || (record.toId===fromId && record.fromId===toId))) return send(res,403,{error:'Not a call participant'});
  if (!record && type !== 'offer') return send(res,404,{error:'Unknown call'});
  if (record && type==='offer' && record.fromId!==fromId) return send(res,403,{error:'Only the caller can renegotiate'});
  if (record && ['decline','busy'].includes(type) && record.state!=='ringing') return send(res,409,{error:'Call is already active'});
  if (record?.endedAt) return send(res,409,{error:'Call already ended'});
  if (record && ['answer','decline','busy'].includes(type) && record.toId!==fromId) return send(res,403,{error:'Only the recipient can answer this call'});
  if (['offer','answer'].includes(type) && (!body.data || typeof body.data !== 'object' || body.data.type!==type || typeof body.data.sdp!=='string' || !body.data.sdp.startsWith('v=0'))) return send(res,400,{error:'Invalid session description'});
  if (type==='ice' && (!body.data || typeof body.data!=='object' || typeof body.data.candidate!=='string' || body.data.candidate.length>4096)) return send(res,400,{error:'Invalid ICE candidate'});
  if (!record && callSessions.size>=2000) return send(res,429,{error:'Call capacity reached'});
  const online = [...clients.values()].some((client) => liveClient(client) && client.userId === toId);
  if (!online) return send(res, 409, { error: 'That device is not online' });

  rememberUser(fromId, { name: fromName });
  trackCallSignal(type, { fromId, fromName, toId, callId, data: body.data ?? null });
  if (usingMysql && type !== 'ice') await persistMysqlState();
  writeToUser(toId, 'signal', {
    fromId,
    fromName,
    toId,
    callId,
    type,
    data: body.data ?? null,
  });
  send(res, 200, { ok: true });
}

async function handleGroupCall(req, res, action) {
  const { body, error } = await readBodyOrFail(req, res);
  if (error) return;
  const result = groupCalls.execute(action, req.auth, body);
  if (usingMysql && ['start', 'join', 'leave'].includes(action)) await persistMysqlState();
  send(res, 200, result);
}

// Registration and login are deliberately separate from the legacy chat routes.
// Never trust id/name/fromId/userId values provided by the browser.
const loginAttempts = new Map();
function rateLimit(req, kind, max, interval) {
  const key = `${kind}:${req.auth?.id || req.socket.remoteAddress || ''}`;
  for (const [key,value] of loginAttempts) if(value.expires <= Date.now()) loginAttempts.delete(key);
  if(loginAttempts.size >= 10000 && !loginAttempts.has(key)) return false;
  const now = Date.now();
  const old = loginAttempts.get(key);
  const record = old && old.expires > now ? old : { count: 0, expires: now + interval };
  record.count++;
  loginAttempts.set(key, record);
  return record.count <= max;
}
const accountLoginFailures = new Map(); // username -> { count, until }
function accountLocked(username) {
  const rec = accountLoginFailures.get(username);
  if (!rec) return false;
  if (rec.until <= Date.now()) { accountLoginFailures.delete(username); return false; }
  return rec.until - Date.now();
}
function noteLoginFailure(username) {
  const rec = accountLoginFailures.get(username) || { count: 0, until: 0 };
  rec.count += 1;
  const delay = Math.min(15 * 60 * 1000, 1000 * (2 ** Math.max(0, rec.count - 5)));
  rec.until = Date.now() + delay;
  accountLoginFailures.set(username, rec);
}
function clearLoginFailures(username) { accountLoginFailures.delete(username); }
function clearLoginAttempts() { /* Keep the IP budget across successful logins. */ }
function sessionCookie(req, token, maxAge) {
  const secure = req.socket.encrypted ? '; Secure' : '';
  return `cb_session=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}${secure}`;
}
function requireSecureLogin(req, res) {
  const ip = String(req.socket.remoteAddress || '').replace(/^::ffff:/, '');
  if (req.socket.encrypted || ip === '127.0.0.1' || ip === '::1') return true;
  send(res, 426, { error: 'Use HTTPS to register or log in from another device on the LAN.' });
  return false;
}
async function sessionResponse(req, res, user) {
  const session = await createSession(user);
  rememberUser(user.user_id, { name: user.name });
  send(res, 200, { ok: true, user: publicUser(user), csrfToken: session.csrfToken }, {
    'Set-Cookie': sessionCookie(req, session.token, 7 * 24 * 60 * 60),
    'Cache-Control': 'no-store',
  });
}
async function handleRegister(req, res) {
  if (!requireSecureLogin(req, res)) return;
  if (!rateLimit(req, 'register', 10, 60 * 60 * 1000)) return send(res, 429, { error: 'Too many registrations. Try again later.' });
  const { body, error } = await readBodyOrFail(req, res);
  if (error) return;
  const name = normalizeName(body.name);
  const username = normalizeUsername(body.username);
  if (!name) return send(res, 400, { error: 'Name must contain 2–24 valid characters.' });
  if (!username) return send(res, 400, { error: 'Username must be 3–24 lowercase letters, numbers, dots or underscores.' });
  if (!validPassword(body.password)) return send(res, 400, { error: 'Password must have 8–128 characters.' });
  try {
    const user = await registerUser(name, username, body.password);
    await sessionResponse(req, res, user);
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY' || String(err.message).includes('UNIQUE constraint failed')) return send(res, 409, { error: 'Username is already taken.' });
    throw err;
  }
}
async function handleLogin(req, res) {
  if (!requireSecureLogin(req, res)) return;
  if (!rateLimit(req, 'login', 7, 15 * 60 * 1000)) return send(res, 429, { error: 'Too many login attempts. Try again later.' });
  const { body, error } = await readBodyOrFail(req, res);
  if (error) return;
  const username = normalizeUsername(body.username);
  if (!username || typeof body.password !== 'string' || body.password.length > 128) {
    return send(res, 401, { error: 'Invalid username or password.' });
  }
  const lockedMs = accountLocked(username);
  if (lockedMs) return send(res, 429, { error: `Account temporarily locked. Try again in ${Math.ceil(lockedMs / 1000)} seconds.` }, { 'Retry-After': String(Math.ceil(lockedMs / 1000)) });
  const user = await loginUser(username, body.password);
  if (!user) {
    noteLoginFailure(username);
    return send(res, 401, { error: 'Invalid username or password.' });
  }
  clearLoginFailures(username);
  clearLoginAttempts(req);
  await sessionResponse(req, res, user);
}
async function handleLogout(req, res) {
  groupCalls.leaveSession(req.auth);
  for(const record of callSessions.values()) {
    if(!record.endedAt && [record.fromId,record.toId].includes(req.auth.id)) {
      const toId=record.fromId===req.auth.id?record.toId:record.fromId;
      writeToUser(toId,'signal',{fromId:req.auth.id,fromName:req.auth.name,toId,callId:record.callId,type:'hangup',data:null});
      finishCallRecord(record.callId,'hangup');
    }
  }
  broadcastCallActivity();
  await invalidateSession(req.auth.sessionId);
  for (const client of clients.values()) {
    if (client.sessionId === req.auth.sessionId) client.res.end();
  }
  send(res, 200, { ok: true }, {
    'Set-Cookie': sessionCookie(req, '', 0),
    'Cache-Control': 'no-store',
  });
}

async function handleLogoutAll(req, res) {
  groupCalls.leaveSession(req.auth);
  for(const record of callSessions.values()) {
    if(!record.endedAt && [record.fromId,record.toId].includes(req.auth.id)) {
      const toId=record.fromId===req.auth.id?record.toId:record.fromId;
      writeToUser(toId,'signal',{fromId:req.auth.id,fromName:req.auth.name,toId,callId:record.callId,type:'hangup',data:null});
      finishCallRecord(record.callId,'hangup');
    }
  }
  broadcastCallActivity();
  await invalidateOtherSessions(req.auth.id, '');
  await invalidateSession(req.auth.sessionId);
  for (const client of clients.values()) {
    if (client.userId === req.auth.id) client.res.end();
  }
  send(res, 200, { ok: true }, {
    'Set-Cookie': sessionCookie(req, '', 0),
    'Cache-Control': 'no-store',
  });
}
function validCsrf(req) {
  const supplied = req.headers['x-csrf-token'];
  if (typeof supplied !== 'string' || !/^[a-f0-9]{64}$/.test(supplied)) return false;
  return timingSafeEqual(Buffer.from(supplied), Buffer.from(req.auth.csrfToken));
}

async function requestHandler(req, res) {
  if (stopping) return send(res, 503, { error: 'Chatterbox is shutting down.' });
  let pathname;
  try { pathname = new URL(req.url, 'http://localhost').pathname; } catch { return send(res,400,{error:'Invalid request URL'}); }
  if (pathname.startsWith('/api/') && req.method==='POST' && pathname!=='/api/files' && !/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) return send(res,415,{error:'Expected application/json'});
  const origin = req.headers.origin;
  if (origin && origin !== `${scheme}://${req.headers.host}`) {
    return send(res, 403, { error: 'Cross-origin requests are not allowed.' });
  }
  if (req.method === 'OPTIONS') return send(res, 405, { error: 'Cross-origin requests are not supported.' });
  if (req.method === 'POST' && pathname === '/api/auth/register') return handleRegister(req, res);
  if (req.method === 'POST' && pathname === '/api/auth/login') return handleLogin(req, res);
  if (req.method === 'GET' && pathname === '/api/health') {
    return send(res, 200, { ok: true, status: 'running' });
  }
  // A signed-out visitor is a normal state, not a failed protected request.
  if (req.method === 'GET' && pathname === '/api/auth/session') {
    if (!requireSecureLogin(req, res)) return;
    const session = await authenticateRequest(req);
    return send(res, 200, {
      user: session ? { id: session.id, name: session.name, username: session.username } : null,
      csrfToken: session?.csrfToken || null,
    });
  }
  if (pathname === '/events' || pathname.startsWith('/api/')) {
    req.auth = await authenticateRequest(req);
    if (!req.auth) return send(res, 401, { error: 'Please log in.' });
    if (!requireSecureLogin(req,res)) return;
    const signalling = pathname === '/api/signal' || pathname === '/api/group-calls/signal';
    const limit = pathname === '/api/files' ? 20 : signalling ? 600 : 240;
    if(!rateLimit(req, pathname === '/api/files' ? 'files' : signalling ? 'signals' : 'api',limit,60000)) return send(res,429,{error:'Too many requests. Try again shortly.'}, {'Retry-After':'60'});
    if (req.method === 'POST' && !validCsrf(req)) return send(res, 403, { error: 'Invalid session security token.' });
  }
  if (req.method === 'GET' && pathname === '/api/auth/me') {
    return send(res, 200, { user: { id: req.auth.id, name: req.auth.name, username: req.auth.username }, csrfToken: req.auth.csrfToken }, { 'Cache-Control': 'no-store' });
  }
  if (req.method === 'POST' && pathname === '/api/auth/logout') return handleLogout(req, res);
  if (req.method === 'POST' && pathname === '/api/auth/logout-all') return handleLogoutAll(req, res);
  if (req.method === 'GET' && pathname === '/events') return handleEvents(req, res);
  if (req.method === 'POST' && pathname === '/api/messages') return handleSend(req, res);
  if (req.method === 'POST' && pathname === '/api/messages/edit') return handleEdit(req, res);
  if (req.method === 'POST' && pathname === '/api/messages/delete') return handleDelete(req, res);
  if (req.method === 'POST' && pathname === '/api/messages/pin') return handlePin(req, res);
  if (req.method === 'POST' && pathname === '/api/friends') return handleAddFriend(req, res);
  if (req.method === 'POST' && pathname === '/api/friends/remove') return handleRemoveFriend(req, res);
  if (req.method === 'POST' && pathname === '/api/groups') return handleCreateGroup(req, res);
  if (req.method === 'POST' && pathname === '/api/groups/leave') return handleLeaveGroup(req, res);
  if (req.method === 'POST' && pathname === '/api/rooms') return handleCreateRoom(req, res);
  if (req.method === 'POST' && pathname === '/api/signal') return handleSignal(req, res);
  if (req.method === 'POST' && /^\/api\/group-calls\/(start|join|leave|update|signal)$/.test(pathname)) return handleGroupCall(req, res, pathname.split('/').pop());
  if (req.method === 'POST' && pathname === '/api/files') return handleFileUpload(req, res);
  if (req.method === 'POST' && pathname === '/api/reactions') return handleReactions(req, res);
  if (req.method === 'POST' && pathname === '/api/read-receipt') return handleReadReceipt(req, res);
  if (req.method === 'POST' && pathname === '/api/typing') return handleTyping(req, res);
  if (req.method === 'GET' && pathname === '/api/friends') {
    return send(res, 200, { friends: friendsFor(req.auth.id) }, { 'Cache-Control': 'no-store' });
  }
  if (req.method === 'GET' && pathname === '/api/search') return handleSearch(req, res);
  if (req.method === 'GET' && pathname === '/api/export') return handleExport(req, res);
  if (req.method === 'GET' && pathname === '/api/calls') {
    const url = new URL(req.url, 'http://localhost');
    const userId = req.auth.id;
    if (!userId) return send(res, 400, { error: 'Missing user id' });
    return send(res, 200, { calls: callsFor(userId) });
  }
  if (req.method === 'GET' && pathname.startsWith('/api/files/')) {
    let fileId;
    try {
      fileId = decodeURIComponent(pathname.slice('/api/files/'.length));
    } catch {
      return send(res, 400, { error: 'Invalid file id' });
    }
    return handleFileDownload(req, res, fileId);
  }
  if (req.method === 'GET' || req.method === 'HEAD') return serveStatic(req, res, pathname);
  return send(res, 405, { error: 'Method not allowed' });
}

function startStunServer() {
  if (process.env.STUN_PORT === '0') return;
  const socket = dgram.createSocket('udp4');
  socket.on('error', (error) => {
    console.warn(`STUN disabled: ${error.message}`);
    try {
      socket.close();
    } catch {
      // Already closed.
    }
  });
  socket.on('message', (msg, rinfo) => {
    if (msg.length < 20) return;
    if (msg.readUInt16BE(0) !== 0x0001) return;
    if (msg.readUInt32BE(4) !== STUN_MAGIC_COOKIE) return;
    if (process.env.DEBUG_STUN) console.log(`STUN request from ${rinfo.address}:${rinfo.port} (${msg.length} bytes)`);

    const response = Buffer.alloc(32);
    response.writeUInt16BE(0x0101, 0);
    response.writeUInt16BE(12, 2);
    response.writeUInt32BE(STUN_MAGIC_COOKIE, 4);
    msg.copy(response, 8, 8, 20);
    response.writeUInt16BE(0x0020, 20);
    response.writeUInt16BE(8, 22);
    response[24] = 0;
    response[25] = 0x01;
    response.writeUInt16BE(rinfo.port ^ (STUN_MAGIC_COOKIE >>> 16), 26);
    const octets = rinfo.address.split('.').map(Number);
    const address = ((octets[0] << 24) | (octets[1] << 16) | (octets[2] << 8) | octets[3]) >>> 0;
    response.writeUInt32BE((address ^ STUN_MAGIC_COOKIE) >>> 0, 28);

    try {
      socket.send(response, rinfo.port, rinfo.address);
    } catch {
      // Ignore replies to unreachable clients.
    }
  });
  socket.bind(STUN_PORT, '0.0.0.0', () => {
    console.log(`STUN listening on UDP ${STUN_PORT} for direct call connections.`);
  });
}


function safeRequestHandler(req, res) {
  Promise.resolve().then(() => requestHandler(req, res)).catch((error) => {
    console.error('Request failed:', error);
    if (res.headersSent) res.destroy();
    else send(res, error.status || 500, { error: error.status ? error.message : 'Internal server error' });
  });
}

let server;
const requestOptions = { requestTimeout: 30000, headersTimeout: 15000 };
if (USE_HTTPS) {
  try {
    server = createSinglePortHttpsServer(
      { ...requestOptions, cert: fs.readFileSync(tlsCertPath), key: fs.readFileSync(tlsKeyPath), handshakeTimeout: 15000 },
      safeRequestHandler,
    );
  } catch (error) {
    console.error(`Could not start HTTPS. Missing or unreadable TLS certificate/key.\n  cert: ${tlsCertPath}\n  key:  ${tlsKeyPath}\n${error.message}`);
    process.exit(1);
  }
} else {
  server = http.createServer(requestOptions, safeRequestHandler);
}

setInterval(async () => {
  if (stopping) return;
  for (const client of clients.values()) {
    if (!liveClient(client)) continue;
    try {
      if (usingMysql && !await validateSession(client.sessionId)) client.res.end();
      else if (liveClient(client)) client.res.write(': ping\n\n');
    } catch {
      client.res.end();
    }
  }
}, 25_000).unref();

setInterval(async () => {
  if (stopping) return;
  try { await cleanupSessions(); }
  catch (error) { console.error('Could not clean up expired sessions:', error.message); }
}, 10 * 60 * 1000).unref();

setInterval(() => {
  for (const channel of [...typing.keys()]) {
    const before = typing.get(channel)?.size || 0;
    typingUsersFor(channel);
    const after = typing.get(channel)?.size || 0;
    if (after !== before) broadcastTyping(channel);
  }
}, 2500).unref();

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`Port ${PORT} is already in use. Stop the existing Chatterbox process before restarting.`);
  } else {
    console.error(err);
  }
  process.exit(1);
});

async function startServer() {
  await initializeStorage();
  loadPersistedState();
  restoreFileIndex();
  startStunServer();
  server.listen(PORT, HOST, () => {
    let addresses = [];
    try {
      addresses = Object.values(os.networkInterfaces())
        .flat()
        .filter((iface) => iface && iface.family === 'IPv4' && !iface.internal)
        .map((iface) => iface.address);
    } catch (error) {
      console.warn('Could not list LAN addresses:', error.message);
    }

    console.log(`Chatterbox is running${USE_HTTPS ? ' with HTTPS' : ''}. Open one of these on any device on the same network:\n`);
    console.log(`  On this machine:  ${scheme}://localhost:${PORT}`);
    for (const address of addresses) console.log(`  On the LAN:       ${scheme}://${address}:${PORT}`);
    if (USE_HTTPS) {
      console.log(`\n  HTTP links also open Chatterbox automatically: http://<LAN-IP>:${PORT} redirects to HTTPS on this same port.`);
      console.log('  The certificate is self-signed unless you supplied your own. Your browser must trust it.');
    }
    else console.log('\n  LAN registration and login require HTTPS. Run "npm run start:https" and open its HTTPS address.');
    if (addresses.length === 0) console.log('  No LAN address found — check your network connection.');
    console.log('\nPress Ctrl+C to stop.');
  });
}

let stopping = false;
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    if (stopping) return;
    stopping = true;
    for (const client of clients.values()) client.res.end();
    server.close(async () => {
      if (usingMysql) await persistMysqlState();
      else if (!flushSqliteState()) process.exit(1);
      await closeStorage();
      process.exit(0);
    });
    setTimeout(() => process.exit(1), 8000).unref();
  });
}

startServer().catch(async (error) => {
  console.error('Could not start Chatterbox:', error.message);
  await closeStorage();
  process.exit(1);
});
