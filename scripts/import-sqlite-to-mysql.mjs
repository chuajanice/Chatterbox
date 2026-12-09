import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { verify } from '../db-migrations.mjs';
import { acquireWriter, connectMysql, sqlDate, transaction } from '../mysql-connection.mjs';
import { MysqlChatState } from '../mysql-chat-state.mjs';

const storageKey = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const accountId = /^[\x21-\x7e]{1,64}$/;
const usernameRule = /^[a-z0-9_.]{3,24}$/i;
const scryptHash = /^scrypt(?:-v1)?\$[a-f0-9]{32}\$[a-f0-9]{128}$/;

function readBackup(filename) {
  if (['-wal', '-shm', '-journal'].some((suffix) => fs.existsSync(filename + suffix))) {
    throw new Error('Supply a verified SQLite backup without WAL/SHM/journal sidecar files.');
  }
  if (!fs.statSync(filename).isFile()) throw new Error('The SQLite backup path must be a file.');
  const sqlite = new DatabaseSync(filename, { readOnly: true });
  try {
    verify(sqlite);
    const tables = new Set(sqlite.prepare("SELECT name FROM sqlite_schema WHERE type = 'table'").all().map((row) => row.name));
    if (!tables.has('schema_info') || !tables.has('users')) throw new Error('No Chatterbox schema in this backup.');
    const version = sqlite.prepare('SELECT MAX(version) AS version FROM schema_info').get().version;
    if (version !== 3 && version !== 4) throw new Error('Provide a Chatterbox SQLite schema version 3 or 4 backup.');
    const users = sqlite.prepare('SELECT user_id, name, username, password_hash, created_at FROM users').all();
    for (const user of users) {
      if (!accountId.test(user.user_id) || !user.name || Array.from(user.name).length > 24 ||
          (user.username == null ? user.password_hash != null :
            !usernameRule.test(user.username) || !scryptHash.test(user.password_hash))) {
        throw new Error('A legacy identity does not fit the MySQL schema. Review the source identities before import.');
      }
    }
    const friendships = sqlite.prepare('SELECT user_id, friend_id, created_at FROM friendships').all();
    const sessions = sqlite.prepare('SELECT COUNT(*) AS count FROM user_sessions').get().count;
    const snapshot = tables.has('app_state')
      ? sqlite.prepare("SELECT value FROM app_state WHERE key = 'chat_state_v1'").get() : null;
    const state = snapshot ? JSON.parse(snapshot.value) : {};
    if (!state || typeof state !== 'object' || Array.isArray(state)) throw new Error('Invalid SQLite chat state.');
    const legacyTables = [...tables].filter((name) =>
      !['schema_info', 'users', 'user_sessions', 'friendships', 'app_state', 'sqlite_sequence'].includes(name));
    return { users, friendships, sessions, state, legacyTables };
  } finally {
    sqlite.close();
  }
}

function prepareState(state, uploads) {
  const histories = [state.generalHistory || [],
    ...['dmHistory', 'roomHistory', 'groupHistory'].flatMap((key) => (state[key] || []).map(([, messages]) => messages))];
  let messages = 0;
  let attachments = 0;
  let missingAttachments = 0;
  const scopeIds = new Set();
  for (const history of histories) {
    scopeIds.clear();
    for (const message of history) {
      if (!accountId.test(message.id) || scopeIds.has(message.id) || !Number.isSafeInteger(message.time) || message.time <= 0) {
        throw new Error('A saved conversation has an invalid or duplicate message ID or timestamp.');
      }
      scopeIds.add(message.id);
      messages++;
      if (message.deleted || message.kind === 'deleted') {
        Object.assign(message, { deleted: true, deletedAt: message.deletedAt || message.time, text: '', file: null });
      }
      if (message.kind !== 'file' || message.deleted) continue;
      const file = message.file;
      if (!file || !storageKey.test(file.id) || !Number.isSafeInteger(file.size) || file.size < 1) {
        throw new Error('An attachment has invalid storage metadata.');
      }
      const fileStat = fs.lstatSync(path.join(uploads, file.id), { throwIfNoEntry: false });
      const available = fileStat?.isFile() && fileStat.size === file.size;
      file.availability = available ? 'available' : 'missing';
      attachments++;
      if (!available) missingAttachments++;
    }
  }
  for (const [, call] of state.callSessions || []) {
    if (call.state === 'ringing' || call.state === 'active') {
      call.state = 'interrupted';
      call.endedAt = Math.max(Date.now(), call.createdAt || 0, call.answeredAt || 0);
    }
  }
  return { messages, attachments, missingAttachments };
}

async function count(db, table) {
  const [[row]] = await db.query(`SELECT COUNT(*) AS entries FROM ${table}`);
  return Number(row.entries);
}

export async function importSqlite({ sqlite, uploads, target, apply = false, archiveLegacy = false }) {
  if (!target || target !== process.env.CHATTERBOX_MYSQL_DATABASE) {
    throw new Error('The explicit --target name must match CHATTERBOX_MYSQL_DATABASE.');
  }
  if (!uploads || !fs.statSync(uploads).isDirectory()) throw new Error('Supply the matching backup upload directory.');
  const source = readBackup(sqlite);
  if (source.legacyTables.length && !archiveLegacy) {
    throw new Error('Additional legacy tables were found. Review them and use --archive-legacy to keep them in the SQLite backup only.');
  }
  const counts = prepareState(source.state, uploads);
  const pairs = new Map();
  for (const friendship of source.friendships) {
    if (friendship.user_id === friendship.friend_id) throw new Error('Legacy friendship references the same user twice.');
    const key = JSON.stringify([friendship.user_id, friendship.friend_id].sort());
    const previous = pairs.get(key);
    if (!pairs.has(key) || (friendship.created_at && (!previous || friendship.created_at < previous))) {
      pairs.set(key, friendship.created_at);
    }
  }
  const db = await connectMysql(target);
  try {
    await acquireWriter(db);
    const dryRun = new Error('Rollback requested for dry run');
    let report;
    try {
      await transaction(db, async () => {
        if (await count(db, 'users') || await count(db, 'messages') || await count(db, 'calls') ||
            await count(db, 'conversations') !== 1) throw new Error('Import requires a new target containing only the General conversation.');
        const [[general]] = await db.query('SELECT kind, public_key FROM conversations');
        if (general.kind !== 'general' || general.public_key !== 'general') throw new Error('The target does not contain the General seed.');
        for (const user of source.users) {
          await db.execute('INSERT INTO users (user_id, username, display_name, password_hash, created_at) VALUES (?, ?, ?, ?, ?)',
            [user.user_id, user.username?.toLowerCase() ?? null, user.name, user.password_hash, sqlDate(user.created_at)]);
        }
        for (const [key, time] of pairs) {
          await db.execute('INSERT INTO friendships VALUES (?, ?, ?)', [...JSON.parse(key), sqlDate(time)]);
        }
        const chat = new MysqlChatState(db);
        const written = await chat.write(source.state);
        const expected = {
          users: source.users.length,
          friendships: pairs.size,
          conversations: chat.channels.size,
          messages: counts.messages,
          attachments: counts.attachments,
          calls: written.calls,
          user_sessions: 0,
        };
        for (const [table, total] of Object.entries(expected)) {
          assert.equal(await count(db, table), total, `Imported ${table} count differs from the source`);
        }
        const [[missing]] = await db.query("SELECT COUNT(*) AS entries FROM attachments WHERE availability = 'missing'");
        assert.equal(Number(missing.entries), counts.missingAttachments);
        report = { target, applied: apply, counts: expected, missingAttachments: counts.missingAttachments,
          sessionsToReauthenticate: source.sessions, sqliteOnlyTables: source.legacyTables };
        if (!apply) throw dryRun;
      });
    } catch (error) {
      if (error !== dryRun) throw error;
    }
    return report;
  } finally {
    await db.end();
  }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  try {
    const { values } = parseArgs({
      options: {
        sqlite: { type: 'string' },
        uploads: { type: 'string' },
        target: { type: 'string' },
        apply: { type: 'boolean', default: false },
        'archive-legacy': { type: 'boolean', default: false },
      },
    });
    if (!values.sqlite || !values.uploads || !values.target) {
      throw new Error('Usage: npm run db:import:mysql -- --sqlite <backup> --uploads <backup directory> --target <empty schema> [--apply]');
    }
    const report = await importSqlite({ ...values, archiveLegacy: values['archive-legacy'] });
    console.log(JSON.stringify(report, null, 2));
  } catch (error) {
    console.error('Chatterbox import stopped:', error.message);
    process.exitCode = 1;
  }
}
