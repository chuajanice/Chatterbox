import assert from 'node:assert/strict';
import { createHash, scryptSync } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';
import { migrate, verifiedBackup } from '../db-migrations.mjs';
import { dmChannel } from '../mysql-chat-state.mjs';
import { connectMysql } from '../mysql-connection.mjs';
import { importSqlite } from './import-sqlite-to-mysql.mjs';

const target = process.env.CHATTERBOX_MYSQL_DATABASE;
assert.ok(target && /_ci$/.test(target), 'test:mysql requires a separate empty database with a name ending in _ci');

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'chatterbox-mysql-test-'));
const filename = path.join(temp, 'source.sqlite');
const backupUploads = path.join(temp, 'source-uploads');
const demoUploads = path.join(temp, 'mysql-uploads');
const aliceId = 'import-alice';
const bobId = 'import-bob';
const eveId = 'import-outsider';
const dm = dmChannel([aliceId, bobId]);
const sourceFileId = '00000000-0000-4000-8000-000000000099';
const missingFileId = '00000000-0000-4000-8000-000000000100';
const sourceFile = 'test attachment bytes';
const password = 'fixture-only-password';
const at = Date.UTC(2026, 0, 2, 12);
let child;
let base;
let childErrors = '';

function checksum(filename) {
  return createHash('sha256').update(fs.readFileSync(filename)).digest('hex');
}

function prepareFixtures() {
  migrate(filename);
  fs.mkdirSync(backupUploads);
  fs.writeFileSync(path.join(backupUploads, sourceFileId), sourceFile);
  fs.cpSync(backupUploads, demoUploads, { recursive: true });
  const db = new DatabaseSync(filename);
  try {
    const salt = 'a'.repeat(32);
    const hash = 'scrypt$' + salt + '$' + scryptSync(password, salt, 64).toString('hex');
    const add = db.prepare('INSERT INTO users (user_id, name, username, password_hash, created_at) VALUES (?, ?, ?, ?, ?)');
    for (const [id, name, username] of [[aliceId, 'Imported Alice', 'import_alice'], [bobId, 'Imported Bob', 'import_bob'],
      [eveId, 'Imported Eve', 'import_eve']]) add.run(id, name, username, hash, at);
    db.prepare('INSERT INTO users (user_id, name) VALUES (?, ?)').run('legacy-identity', 'Legacy identity');
    db.prepare('INSERT INTO user_sessions VALUES (?, ?, ?, ?)').run('f'.repeat(64), aliceId, at, at + 60000);
    db.prepare('INSERT INTO friendships VALUES (?, ?, ?), (?, ?, ?)').run(aliceId, bobId, at, bobId, aliceId, at);
    const baseMessage = { userId: aliceId, name: 'Imported Alice', time: at, channel: dm };
    const state = {
      generalHistory: [
        { id: 'imported-general', userId: 'legacy-identity', name: 'Legacy identity', text: 'From SQLite 🌏', time: at },
      ],
      dmHistory: [[dm, [
        { ...baseMessage, id: 'legacy-text', text: 'Private history', mentions: [bobId], readBy: [bobId],
          reactions: { '👍': [bobId] }, pinnedAt: at + 1, pinnedBy: bobId },
        { ...baseMessage, id: 'legacy-file', kind: 'file', text: 'Notes', time: at + 1,
          file: { id: sourceFileId, name: 'Notes.txt', type: 'application/octet-stream', size: Buffer.byteLength(sourceFile) },
          replyTo: { id: 'legacy-text', name: 'Imported Alice', userId: aliceId, text: 'Private history' } },
        { ...baseMessage, id: 'missing-file', kind: 'file', text: 'Missing', time: at + 2,
          file: { id: missingFileId, name: 'Missing.txt', type: 'application/octet-stream', size: 23 } },
      ]]],
      rooms: [{ id: 'import-room', name: 'Imported room', createdBy: bobId, time: at }],
      roomHistory: [['import-room', []]],
      groups: [{ id: 'import-group', name: 'Imported group', createdBy: aliceId, time: at, members: [aliceId, bobId] }],
      groupHistory: [['import-group', []]],
      callSessions: [['fixture-direct', { callId: 'fixture-direct', fromId: aliceId, toId: bobId, state: 'active',
        createdAt: at, answeredAt: at + 1000, endedAt: 0, duration: 0 }]],
      callHistory: [],
    };
    db.prepare("INSERT INTO app_state VALUES ('chat_state_v1', ?, ?)").run(JSON.stringify(state), at);
  } finally {
    db.close();
  }
}

async function start() {
  const socket = net.createServer();
  socket.listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const { port } = socket.address();
  await new Promise((resolve) => socket.close(resolve));
  const lanTest = process.env.CHATTERBOX_TEST_LAN === '1';
  const address = lanTest ? Object.values(os.networkInterfaces()).flat().find(
    (iface) => iface?.family === 'IPv4' && !iface.internal)?.address : '127.0.0.1';
  assert.ok(address, 'LAN test requires a non-loopback IPv4 address');
  base = `http://${address}:${port}`;
  childErrors = '';
  child = spawn(process.execPath, ['server.js'], {
    env: {
      ...process.env, CHATTERBOX_STORAGE: 'mysql', CHATTERBOX_DB_PATH: path.join(temp, 'must-not-create.sqlite'),
      CHATTERBOX_FILES_DIR: demoUploads, CHATTERBOX_HOST: address, STUN_PORT: '0', PORT: String(port),
    },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  child.stderr.on('data', (chunk) => { childErrors += chunk; });
  for (let attempt = 0; attempt < 100; attempt++) {
    try {
      if ((await fetch(base + '/api/health', { signal: AbortSignal.timeout(400) })).ok) return;
    } catch {
      if (child.exitCode !== null) break;
    }
    await sleep(50);
  }
  throw new Error('MySQL app failed to start: ' + childErrors);
}

async function stop() {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const timer = setTimeout(() => child.kill('SIGKILL'), 10000);
  try {
    const done = once(child, 'exit');
    child.kill('SIGTERM');
    const [code] = await done;
    assert.equal(code, 0, childErrors);
  } finally {
    clearTimeout(timer);
  }
}

async function api(route, user, payload, raw) {
  const headers = {};
  if (user) {
    headers.Cookie = user.cookie;
    headers['X-CSRF-Token'] = user.csrfToken;
  }
  const post = payload !== undefined || raw !== undefined;
  if (post) headers['Content-Type'] = raw === undefined ? 'application/json' : 'application/octet-stream';
  const response = await fetch(base + route, {
    method: post ? 'POST' : 'GET', headers, body: raw ?? (post ? JSON.stringify(payload) : undefined),
    signal: AbortSignal.timeout(7000),
  });
  const body = response.headers.get('content-type')?.startsWith('application/json') ? await response.json() : await response.text();
  return { response, body };
}

async function login(username) {
  const { response, body } = await api('/api/auth/login', null, { username, password });
  assert.equal(response.status, 200, JSON.stringify(body));
  return { ...body, cookie: response.headers.get('set-cookie').split(';')[0] };
}

async function checkDatabase(sql, parameters, value) {
  const db = await connectMysql();
  try {
    const [[row]] = await db.execute(sql, parameters);
    assert.equal(String(row.result), String(value));
  } finally {
    await db.end();
  }
}

try {
  prepareFixtures();
  const backup = await verifiedBackup(filename);
  const before = [filename, backup, path.join(backupUploads, sourceFileId)].map(checksum);
  const options = { sqlite: backup, uploads: backupUploads, target };
  const rehearsal = await importSqlite(options);
  assert.equal(rehearsal.applied, false);
  assert.equal(rehearsal.missingAttachments, 1);
  assert.equal(rehearsal.sessionsToReauthenticate, 1);
  await checkDatabase('SELECT COUNT(*) AS result FROM users', [], 0);

  const applied = await importSqlite({ ...options, apply: true });
  assert.deepEqual(applied.counts, {
    users: 4, friendships: 1, conversations: 4, messages: 4, attachments: 2, calls: 1, user_sessions: 0,
  });
  await assert.rejects(importSqlite({ ...options, apply: true }), /requires a new target/);
  assert.deepEqual([filename, backup, path.join(backupUploads, sourceFileId)].map(checksum), before);
  console.log('PASS: verified SQLite backup, dry-run rollback, successful separate import, missing files, repeat-import guard and preserved source checksums');

  await start();
  await assert.rejects(importSqlite(options), /already has a Chatterbox writer/);
  const alice = await login('IMPORT_ALICE');
  const bob = await login('import_bob');
  const eve = await login('import_eve');
  const registration = await api('/api/auth/register', null, { name: 'Fresh user', username: 'mysql_fresh', password });
  assert.equal(registration.response.status, 200);
  assert.equal((await api('/api/auth/register', null, { name: 'Duplicate', username: 'MYSQL_FRESH', password })).response.status, 409);
  assert.equal((await api('/api/friends', alice)).body.friends[0].id, bobId);
  const exportRoute = '/api/export?channel=' + encodeURIComponent(dm);
  const first = (await api(exportRoute, bob)).body.messages;
  assert.equal(first[0].text, 'Private history');
  assert.equal(first[1].replyTo.userId, aliceId);
  assert.equal((await api(exportRoute, eve)).response.status, 403);
  assert.equal((await api('/api/files/' + sourceFileId, bob)).body, sourceFile);
  assert.equal((await api('/api/files/' + sourceFileId, eve)).response.status, 403);
  assert.equal((await api('/api/files/' + missingFileId, bob)).response.status, 404);
  assert.equal((await api('/api/calls', alice)).body.calls[0].state, 'interrupted');

  const written = await api('/api/messages', alice, { channel: dm, text: 'Saved by MySQL' });
  assert.equal(written.response.status, 200);
  const messageId = written.body.message.id;
  assert.equal((await api('/api/messages/edit', alice, { channel: dm, messageId, text: 'Edited in MySQL' })).response.status, 200);
  const upload = await api('/api/files?channel=' + encodeURIComponent(dm) + '&filename=New.txt', alice, undefined, 'new upload');
  assert.equal(upload.response.status, 200);
  const group = await api('/api/groups', alice, { nameValue: 'New MySQL group', members: [bobId] });
  assert.equal(group.response.status, 200);
  assert.equal((await api('/api/groups/leave', bob, { channel: group.body.group.channel })).response.status, 200);
  await stop();
  await start();
  assert.equal((await api('/api/auth/me', alice)).response.status, 200);
  assert.ok((await api(exportRoute, bob)).body.messages.some((item) => item.text === 'Edited in MySQL'));
  const newFile = '/api/files/' + upload.body.message.file.id;
  assert.equal((await api(newFile, bob)).body, 'new upload');
  assert.equal((await api('/api/export?channel=' + group.body.group.channel, bob)).response.status, 403);
  assert.equal((await api('/api/messages/delete', alice, { channel: dm, messageId: upload.body.message.id })).response.status, 200);
  assert.equal((await api(newFile, bob)).response.status, 404);
  await checkDatabase('SELECT kind AS result FROM messages WHERE public_id = ?', [upload.body.message.id], 'deleted');
  assert.equal(fs.existsSync(path.join(temp, 'must-not-create.sqlite')), false);
  assert.deepEqual([filename, backup, path.join(backupUploads, sourceFileId)].map(checksum), before);
  console.log('PASS: imported login, registration, users and friends, private history and files, normalized writes, restart, revocation and tombstones');
} finally {
  try {
    await stop();
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}
