import { randomUUID, randomBytes, createHash, scrypt as rawScrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { createSqliteStore } from './sqlite-store.mjs';

const backend = process.env.CHATTERBOX_STORAGE || 'sqlite';
if (!['sqlite', 'mysql'].includes(backend)) throw new Error('CHATTERBOX_STORAGE must be sqlite or mysql');
export const usingMysql = backend === 'mysql';
let store;

export async function initializeStorage() {
  if (usingMysql) {
    if (process.getBuiltinModule?.('node:sea')?.isSea?.()) {
      throw new Error('Run Chatterbox with Node.js to use MySQL.');
    }
    const { createMysqlStore } = await import('./mysql-store.mjs');
    store = await createMysqlStore();
  } else {
    store = createSqliteStore();
  }
}

export function closeStorage() { return store?.close(); }

const rawHash = promisify(rawScrypt);
let hashing = 0;
async function scrypt(password, salt, length, legacy = false) {
  if (hashing >= 4) throw Object.assign(new Error('Authentication busy. Try again shortly.'), {status:429});
  hashing++;
  try { return await rawHash(password, salt, length, {N: legacy ? 16384 : 131072, r:8, p:1, maxmem:160*1024*1024}); }
  finally { hashing--; }
}
export const SESSION_DURATION_MS = 7 * 24 * 60 * 60 * 1000;
export function publicUser(user) {
  return { id: user.user_id, name: user.name, username: user.username };
}
export function lookupUser(id) { return store.lookupUser(id); }
export function normalizeUsername(value) {
  const username = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return /^[a-z0-9_.]{3,24}$/.test(username) ? username : '';
}
export function normalizeName(value) {
  const name = typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '';
  return name.length >= 2 && name.length <= 24 && !/[<>\x00-\x1f\x7f]/.test(name) ? name : '';
}
export function validPassword(value) {
  return typeof value === 'string' && value.length >= 8 && value.length <= 128;
}
export async function hashPassword(password) {
  const salt = randomBytes(16).toString('hex');
  const digest = await scrypt(password, salt, 64);
  return `scrypt-v1$${salt}$${digest.toString('hex')}`;
}
export async function verifyPassword(password, stored) {
  if (typeof stored !== 'string' || !/^scrypt(?:-v1)?\$/.test(stored)) return false;
  const parts = stored.split('$');
  if (parts.length !== 3 || !/^[a-f0-9]{32}$/.test(parts[1]) || !/^[a-f0-9]{128}$/.test(parts[2])) return false;
  const digest = await scrypt(password, parts[1], 64, parts[0] === 'scrypt');
  return timingSafeEqual(digest, Buffer.from(parts[2], 'hex'));
}
export async function registerUser(name, username, password) {
  const user_id = randomUUID();
  const password_hash = await hashPassword(password);
  await store.insertUser(user_id, name, username, password_hash, Date.now());
  return { user_id, name, username };
}
export async function loginUser(username, password) {
  const user = await store.userByName(username);
  // Burn comparable password-hashing time for unknown usernames.
  if (!user) {
    await scrypt(password, '00000000000000000000000000000000', 64);
    return null;
  }
  return await verifyPassword(password, user.password_hash) ? user : null;
}
function hashToken(token) { return createHash('sha256').update(token).digest('hex'); }
export function csrfForToken(token) { return createHash('sha256').update(`chatterbox-csrf:${token}`).digest('hex'); }
export async function createSession(user) {
  const token = randomBytes(32).toString('base64url');
  const now = Date.now();
  await store.insertSession(hashToken(token), user.user_id, now, now + SESSION_DURATION_MS);
  return { token, expiresAt: now + SESSION_DURATION_MS, csrfToken: csrfForToken(token) };
}
export async function authenticateRequest(req) {
  const cookies = String(req.headers.cookie || '').split(';').map((pair) => pair.trim());
  const item = cookies.find((pair) => pair.startsWith('cb_session='));
  const token = item ? item.slice('cb_session='.length) : '';
  if (!/^[a-zA-Z0-9_-]{43}$/.test(token)) return null;
  const session = await store.findSession(hashToken(token), Date.now());
  return session ? { ...publicUser(session), sessionId: session.session_id, expiresAt: session.expires_at, csrfToken: csrfForToken(token) } : null;
}
export function invalidateSession(id) { return store.revokeSession(id); }
export function invalidateOtherSessions(userId, keepSessionId = '') { return store.revokeOtherSessions(userId, keepSessionId); }
export function friendsOf(userId) { return store.friendsOf(userId); }
export function addFriend(userId, friendId) {
  if (userId && friendId && userId !== friendId) return store.addFriend(userId, friendId, Date.now());
}
export function removeFriend(userId, friendId) {
  if (userId && friendId && userId !== friendId) return store.removeFriend(userId, friendId);
}
export function cleanupSessions() { return store.removeExpired(Date.now()); }
export function sessionActive(id) { return store.sessionActive(id, Date.now()); }
export function validateSession(id) { return store.findSession(id, Date.now()); }
export function loadAppState(key) { return store.loadState(key); }
export function saveAppState(key, value) { return store.saveState(key, value); }
