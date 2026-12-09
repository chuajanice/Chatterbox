import { epoch, sqlDate } from './mysql-connection.mjs';

const visibleHistory = 300;
const callHistoryLimit = 50;
const fingerprint = (value) => JSON.stringify(value);
const messageKey = (channel, id) => JSON.stringify([channel, id]);
export const dmChannel = (users) => 'dm:' + [...users].sort().map(encodeURIComponent).join(':');

function histories(state) {
  return [
    ['general', state.generalHistory || []],
    ...(state.dmHistory || []),
    ...(state.roomHistory || []).map(([id, messages]) => [`room:${id}`, messages]),
    ...(state.groupHistory || []).map(([id, messages]) => [`group:${id}`, messages]),
  ];
}

function callRows(state) {
  const calls = new Map();
  const add = (call) => {
    if (!call?.fromId || !call.channel || !call.callId) return;
    calls.set(messageKey(call.channel, call.callId), call);
  };
  for (const [channel, messages] of histories(state)) {
    for (const message of messages) {
      if (message.kind === 'call') add({ ...message.call, channel });
    }
  }
  for (const [, call] of state.callSessions || []) {
    if (!call.fromId || !call.toId) continue;
    add({ ...call, channel: dmChannel([call.fromId, call.toId]) });
  }
  for (const call of state.groupCallRecords || []) add(call);
  return calls;
}

async function rows(db, sql, parameters = []) {
  const [result] = await db.query(sql, parameters);
  return result;
}

export class MysqlChatState {
  constructor(db) {
    this.db = db;
    this.channels = new Map();
    this.previous = {};
  }

  async ensureChannel(key, item = {}) {
    if (this.channels.has(key)) return this.channels.get(key);
    const [kind, publicKey] = key.split(':');
    if (!['general', 'room', 'group', 'dm'].includes(kind)) throw new Error('Unrecognized conversation type');
    if (kind === 'dm') {
      const parts = key.slice(3).split(':').map(decodeURIComponent).sort();
      if (parts.length !== 2 || parts[0] === parts[1] || !parts.every(Boolean)) throw new Error('Invalid DM pair');
      const [existing] = await rows(this.db,
        'SELECT conversation_id FROM direct_pairs WHERE user_low_id = ? AND user_high_id = ?', parts);
      if (existing) {
        this.channels.set(key, existing.conversation_id);
        return existing.conversation_id;
      }
      const [created] = await this.db.query("INSERT INTO conversations (kind) VALUES ('dm')");
      await this.db.query('INSERT INTO direct_pairs VALUES (?, ?, ?)', [created.insertId, ...parts]);
      this.channels.set(key, created.insertId);
      return created.insertId;
    }

    const [found] = await rows(this.db, 'SELECT conversation_id FROM conversations WHERE kind = ? AND public_key = ?',
      [kind, kind === 'general' ? 'general' : publicKey]);
    const id = found?.conversation_id ?? (await this.db.query(
      'INSERT INTO conversations (kind, public_key, title, created_by, created_at) VALUES (?, ?, ?, ?, ?)',
      [kind, publicKey, item.name, item.createdBy || null, sqlDate(item.time)]))[0].insertId;
    this.channels.set(key, id);
    return id;
  }

  async write(state) {
    const oldGroups = new Map((this.previous.groups || []).map((group) => [group.id, group]));
    for (const room of state.rooms || []) await this.ensureChannel(`room:${room.id}`, room);
    for (const group of state.groups || []) {
      const id = await this.ensureChannel(`group:${group.id}`, group);
      const old = oldGroups.get(group.id);
      oldGroups.delete(group.id);
      const before = new Set(old?.members || []);
      const after = new Set(group.members);
      for (const user of before) {
        if (!after.has(user)) await this.db.query('DELETE FROM group_members WHERE conversation_id = ? AND user_id = ?', [id, user]);
      }
      for (const user of after) {
        if (!before.has(user)) await this.db.query('INSERT INTO group_members (conversation_id, user_id) VALUES (?, ?)', [id, user]);
      }
    }
    for (const [key] of oldGroups) {
      const id = this.channels.get(`group:${key}`);
      await this.db.query('DELETE FROM group_members WHERE conversation_id = ?', [id]);
      await this.db.query('UPDATE conversations SET archived_at = UTC_TIMESTAMP(3) WHERE conversation_id = ?', [id]);
    }

    const previousCalls = callRows(this.previous);
    const groupHistory = new Map(state.groupCallHistory || []);
    for (const [key, call] of callRows(state)) {
      const members = call.kind === 'group'
        ? [...groupHistory].flatMap(([user, entries]) => entries
            .filter((entry) => entry.callId === call.callId && entry.channel === call.channel)
            .map((entry) => [user, entry.joinedAt, entry.endedAt, entry.duration]))
        : [[call.fromId, call.answeredAt || call.createdAt, call.endedAt, call.duration],
           [call.toId, call.answeredAt, call.endedAt, call.answeredAt ? call.duration : 0]];
      if (call.kind === 'group' && !members.some(([user]) => user === call.fromId)) members.push([call.fromId, null, null, 0]);
      const old = previousCalls.get(key);
      const previousHistory = this.previous.groupCallHistory;
      if (fingerprint(old) === fingerprint(call) &&
          (call.kind !== 'group' || fingerprint(groupHistoryEntries(previousHistory, call)) === fingerprint(groupHistoryEntries(state.groupCallHistory, call)))) continue;
      const conversation = await this.ensureChannel(call.channel);
      const [result] = await this.db.query(`INSERT INTO calls
        (conversation_id, public_id, started_by, media_kind, state, created_at, answered_at, ended_at, duration_seconds)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) AS incoming
        ON DUPLICATE KEY UPDATE call_pk = LAST_INSERT_ID(call_pk), state = incoming.state,
          answered_at = incoming.answered_at, ended_at = incoming.ended_at, duration_seconds = incoming.duration_seconds`,
        [conversation, call.callId, call.fromId, call.withVideo ? 'video' : 'voice',
          call.state, new Date(call.createdAt || call.endedAt), sqlDate(call.answeredAt), sqlDate(call.endedAt), call.duration || 0]);
      for (const [user, joined, left, duration] of members) {
        if (!user) continue;
        await this.db.query(`INSERT INTO call_participants (call_pk, user_id, joined_at, left_at, duration_seconds)
          VALUES (?, ?, ?, ?, ?) AS incoming ON DUPLICATE KEY UPDATE
          joined_at = COALESCE(call_participants.joined_at, incoming.joined_at),
          left_at = incoming.left_at, duration_seconds = incoming.duration_seconds`,
          [result.insertId, user, sqlDate(joined), sqlDate(left), duration || 0]);
      }
    }

    const oldMessages = new Map(histories(this.previous).flatMap(([channel, items]) =>
      items.map((message) => [messageKey(channel, message.id), message])));
    const written = [];
    for (const [channel, messages] of histories(state)) {
      const conversation = await this.ensureChannel(channel);
      for (const message of messages) {
        const old = oldMessages.get(messageKey(channel, message.id));
        if (fingerprint(old) === fingerprint(message)) continue;
        const [result] = await this.db.query(`INSERT INTO messages
          (conversation_id, public_id, sender_id, sender_name_at_send, kind, body, created_at, edited_at, deleted_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) AS incoming ON DUPLICATE KEY UPDATE
          message_pk = LAST_INSERT_ID(message_pk), kind = incoming.kind, body = incoming.body,
          edited_at = incoming.edited_at, deleted_at = incoming.deleted_at, revision = messages.revision + 1`,
          [conversation, message.id, message.userId, message.name, message.deleted ? 'deleted' : message.kind || 'text',
            message.text || '', new Date(message.time), sqlDate(message.editedAt), sqlDate(message.deletedAt)]);
        written.push({ conversation, id: result.insertId, message, old });
      }
    }
    for (const item of written) await this.writeDetails(item);

    return {
      conversations: histories(state).length,
      messages: histories(state).reduce((total, [, messages]) => total + messages.length, 0),
      calls: callRows(state).size,
    };
  }

  async writeDetails({ conversation, id, message, old }) {
    const replace = async (table, before, after, insert) => {
      if (fingerprint(before) === fingerprint(after)) return;
      if (before !== undefined && before !== null) await this.db.query(`DELETE FROM ${table} WHERE message_pk = ?`, [id]);
      if (after !== undefined && after !== null) await insert(after);
    };
    await replace('attachments', old?.file, message.file, (file) => this.db.query('INSERT INTO attachments VALUES (?, ?, ?, ?, ?, ?)',
      [id, file.id, file.name, file.type, file.size, file.availability || 'available']));
    await replace('message_replies', old?.replyTo, message.replyTo, async (reply) => {
      const [target] = await rows(this.db, 'SELECT message_pk FROM messages WHERE conversation_id = ? AND public_id = ?', [conversation, reply.id]);
      await this.db.query(`INSERT INTO message_replies
        (conversation_id, message_pk, target_message_pk, unresolved_target_public_id, quoted_user_id, quoted_sender_name, quoted_text)
        VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [conversation, id, target?.message_pk ?? null, target ? null : reply.id, reply.userId || null, reply.name, reply.text]);
    });
    await replace('message_mentions', old?.mentions, message.mentions, async (users) => {
      for (const user of users) await this.db.query('INSERT INTO message_mentions VALUES (?, ?)', [id, user]);
    });
    await replace('message_reads', old?.readBy, message.readBy, async (users) => {
      for (const user of users) await this.db.query('INSERT INTO message_reads VALUES (?, ?, ?)',
        [id, user, sqlDate(message.readTimes?.[user])]);
    });
    await replace('message_reactions', old?.reactions, message.reactions, async (reactions) => {
      for (const [emoji, users] of Object.entries(reactions)) {
        for (const user of users) await this.db.query('INSERT INTO message_reactions VALUES (?, ?, ?)', [id, user, emoji]);
      }
    });
    await replace('message_pins', old?.pinnedAt, message.pinnedAt, async (time) => {
      if (time) await this.db.query('INSERT INTO message_pins VALUES (?, ?, ?)', [id, message.pinnedBy, new Date(time)]);
    });
    await replace('call_messages', old?.call, message.call, async (call) => {
      const [found] = await rows(this.db, 'SELECT call_pk FROM calls WHERE conversation_id = ? AND public_id = ?', [conversation, call.callId]);
      if (!found) throw new Error('Chat summary references a missing call');
      await this.db.query('INSERT INTO call_messages VALUES (?, ?, ?)', [conversation, id, found.call_pk]);
    });
  }

  async read() {
    const state = { generalHistory: [], rooms: [], roomHistory: [], groups: [], groupHistory: [], dmHistory: [],
      callSessions: [], callHistory: [], groupCallRecords: [], groupCallHistory: [] };
    const channelById = new Map();
    const historyById = new Map();
    const conversations = await rows(this.db, `SELECT c.*, d.user_low_id, d.user_high_id FROM conversations c
      LEFT JOIN direct_pairs d USING (conversation_id)`);
    const memberRows = await rows(this.db, 'SELECT conversation_id, user_id FROM group_members ORDER BY user_id');
    const groupMembers = collect(memberRows, (row) => row.conversation_id, (row) => row.user_id);
    for (const row of conversations) {
      const id = row.conversation_id;
      const channel = row.kind === 'dm' ? dmChannel([row.user_low_id, row.user_high_id])
        : row.kind === 'general' ? 'general' : `${row.kind}:${row.public_key}`;
      this.channels.set(channel, id);
      channelById.set(id, channel);
      if (row.archived_at) continue;
      const history = row.kind === 'general' ? state.generalHistory : [];
      historyById.set(id, history);
      const item = { id: row.public_key, name: row.title, createdBy: row.created_by || '', time: epoch(row.created_at) };
      if (row.kind === 'room') {
        state.rooms.push(item);
        state.roomHistory.push([item.id, history]);
      } else if (row.kind === 'group') {
        state.groups.push({ ...item, members: groupMembers.get(id) || [] });
        state.groupHistory.push([item.id, history]);
      } else if (row.kind === 'dm') {
        state.dmHistory.push([channel, history]);
      }
    }

    const messages = new Map();
    const messageRows = await rows(this.db, `WITH timeline AS (
      SELECT m.*, ROW_NUMBER() OVER (PARTITION BY conversation_id ORDER BY m.message_pk DESC) AS position_in_chat
      FROM messages m JOIN conversations c USING (conversation_id) WHERE c.archived_at IS NULL
    ) SELECT * FROM timeline WHERE position_in_chat <= ? ORDER BY message_pk`, [visibleHistory]);
    for (const row of messageRows) {
      const message = {
        id: row.public_id, userId: row.sender_id, name: row.sender_name_at_send,
        text: row.body, time: epoch(row.created_at), channel: channelById.get(row.conversation_id), readBy: [],
      };
      if (row.kind !== 'text') message.kind = row.kind;
      if (row.edited_at) message.editedAt = epoch(row.edited_at);
      if (row.deleted_at) Object.assign(message, { deleted: true, deletedAt: epoch(row.deleted_at) });
      messages.set(row.message_pk, message);
      historyById.get(row.conversation_id).push(message);
    }
    state.dmHistory = state.dmHistory.filter(([, history]) => history.length);
    const callSql = `SELECT c.*, u.display_name AS from_name, peer.display_name AS to_name,
      d.user_low_id, d.user_high_id, conv.title
      FROM calls c JOIN conversations conv USING (conversation_id)
      JOIN users u ON u.user_id = c.started_by LEFT JOIN direct_pairs d USING (conversation_id)
      LEFT JOIN users peer ON peer.user_id = IF(c.started_by = d.user_low_id, d.user_high_id, d.user_low_id)`;
    const callRecords = new Map();
    const participantRows = await rows(this.db, `WITH recent AS (
      SELECT p.*, ROW_NUMBER() OVER (PARTITION BY p.user_id ORDER BY c.created_at DESC, c.call_pk DESC) AS position_in_history
      FROM call_participants p JOIN calls c USING (call_pk)
    ) SELECT * FROM recent WHERE position_in_history <= ? ORDER BY position_in_history`, [callHistoryLimit]);
    for (const batch of chunks([...new Set(participantRows.map((row) => row.call_pk))])) {
      for (const row of await rows(this.db, callSql + ' WHERE c.call_pk IN (?)', [batch])) {
        callRecords.set(row.call_pk, callRecord(row, channelById));
      }
    }
    const directHistory = new Map();
    const groupHistory = new Map();
    for (const participant of participantRows) {
      const call = callRecords.get(participant.call_pk);
      if (call.kind === 'direct') {
        append(directHistory, participant.user_id, call.callId);
      } else {
        append(groupHistory, participant.user_id, {
          kind: 'group', callId: call.callId, channel: call.channel, peerName: call.title,
          direction: participant.user_id === call.fromId ? 'outgoing' : 'incoming', withVideo: call.withVideo,
          createdAt: call.createdAt, joinedAt: epoch(participant.joined_at), answeredAt: call.answeredAt,
          endedAt: epoch(participant.left_at) || call.endedAt, duration: participant.duration_seconds, state: call.state,
        });
      }
    }
    for (const call of callRecords.values()) {
      if (call.kind === 'direct') state.callSessions.push([call.callId, call]);
    }
    state.callHistory = [...directHistory];
    state.groupCallHistory = [...groupHistory];

    for (const ids of chunks([...messages.keys()])) {
      const read = (table) => rows(this.db, `SELECT * FROM ${table} WHERE message_pk IN (?)`, [ids]);
      for (const row of await read('attachments')) {
        messages.get(row.message_pk).file = {
          id: row.storage_key, name: row.display_filename, type: row.mime_type, size: row.byte_size, availability: row.availability,
        };
      }
      for (const row of await rows(this.db, `SELECT r.*, m.public_id AS target_public_id FROM message_replies r
        LEFT JOIN messages m ON m.message_pk = r.target_message_pk WHERE r.message_pk IN (?)`, [ids])) {
        messages.get(row.message_pk).replyTo = {
          id: row.target_public_id || row.unresolved_target_public_id, userId: row.quoted_user_id,
          name: row.quoted_sender_name, text: row.quoted_text,
        };
      }
      for (const row of await read('message_mentions')) (messages.get(row.message_pk).mentions ??= []).push(row.user_id);
      for (const row of await read('message_reads')) {
        const message = messages.get(row.message_pk);
        message.readBy.push(row.user_id);
        if (row.read_at) (message.readTimes ??= {})[row.user_id] = epoch(row.read_at);
      }
      for (const row of await read('message_reactions')) {
        const reactions = messages.get(row.message_pk).reactions ??= {};
        (reactions[row.emoji] ??= []).push(row.user_id);
      }
      for (const row of await read('message_pins')) {
        Object.assign(messages.get(row.message_pk), { pinnedAt: epoch(row.pinned_at), pinnedBy: row.pinned_by });
      }
      const links = await read('call_messages');
      if (links.length) {
        const keys = links.map((row) => row.call_pk);
        for (const row of await rows(this.db, callSql + ' WHERE c.call_pk IN (?)', [keys])) {
          const call = callRecord(row, channelById);
          if (call.kind === 'direct' && call.state === 'ended' && !call.answeredAt) call.state = 'missed';
          callRecords.set(row.call_pk, call);
        }
        for (const row of links) {
          const { callId, kind, fromId, toId, withVideo, state, createdAt, answeredAt, endedAt, duration } = callRecords.get(row.call_pk);
          messages.get(row.message_pk).call = {
            callId, kind, fromId, toId: toId || null, withVideo, state, createdAt, answeredAt, endedAt, duration,
          };
        }
      }
    }
    return state;
  }
}

function groupHistoryEntries(history = [], call) {
  return history.flatMap(([user, entries]) => entries
    .filter((entry) => entry.callId === call.callId && entry.channel === call.channel)
    .map((entry) => [user, entry]));
}

function callRecord(row, channels) {
  const channel = channels.get(row.conversation_id);
  return {
    callId: row.public_id, channel, kind: channel.startsWith('dm:') ? 'direct' : 'group',
    fromId: row.started_by, fromName: row.from_name, toName: row.to_name,
    toId: row.user_low_id === row.started_by ? row.user_high_id : row.user_low_id, title: row.title,
    withVideo: row.media_kind === 'video', state: row.state, createdAt: epoch(row.created_at),
    answeredAt: epoch(row.answered_at), endedAt: epoch(row.ended_at), duration: row.duration_seconds,
  };
}

function append(map, key, value) {
  if (!map.has(key)) map.set(key, []);
  map.get(key).push(value);
}

function collect(values, key, value) {
  const result = new Map();
  for (const item of values) append(result, key(item), value(item));
  return result;
}

function* chunks(values) {
  for (let i = 0; i < values.length; i += 250) yield values.slice(i, i + 250);
}
