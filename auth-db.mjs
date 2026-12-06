import { DatabaseSync } from 'node:sqlite';
import { randomUUID, randomBytes, createHash, scrypt as rawScrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { migrate } from './db-migrations.mjs';
const sea = (() => { try { return process.getBuiltinModule?.('node:sea'); } catch { return null; } })();
const appDir = sea?.isSea?.() ? path.dirname(process.execPath) : (typeof __dirname !== 'undefined' ? __dirname : path.dirname(process.argv[1] || process.execPath));

const rawHash = promisify(rawScrypt);
let hashing = 0;
async function scrypt(password, salt, length, legacy = false) {
  if (hashing >= 4) throw Object.assign(new Error('Authentication busy. Try again shortly.'), {status:429});
  hashing++;
  try { return await rawHash(password, salt, length, {N: legacy ? 16384 : 131072, r:8, p:1, maxmem:160*1024*1024}); }
  finally { hashing--; }
}
const dbPath = path.resolve(process.env.CHATTERBOX_DB_PATH || path.join(appDir, 'chatterbox.sqlite'));
function openDb() {
  const d = new DatabaseSync(dbPath);
  d.exec('PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON');
  d.exec('CREATE TABLE IF NOT EXISTS schema_info(version INTEGER PRIMARY KEY, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)');
  const version = d.prepare("SELECT MAX(version) AS version FROM schema_info").get().version || 0;
  if (version === 3 || version === 4) {
    d.exec(`CREATE TABLE IF NOT EXISTS app_state (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL)`);
    return d;
  }
  d.close();
  if (version === 0) {
    migrate(dbPath);
    const d2 = new DatabaseSync(dbPath);
    d2.exec('PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON');
    const v2 = d2.prepare("SELECT MAX(version) AS version FROM schema_info").get().version || 0;
    if (v2 < 3) { d2.close(); throw new Error('Database migration failed.'); }
    d2.exec(`CREATE TABLE IF NOT EXISTS app_state (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL)`);
    return d2;
  }
  throw new Error('Database migration required: run "node scripts/migrate-db.mjs" before starting.');
}
const db = openDb();

export const SESSION_DURATION_MS = 7 * 24 * 60 * 60 * 1000;
const byUsername = db.prepare('SELECT * FROM users WHERE username = ? COLLATE NOCASE');
const byId = db.prepare('SELECT user_id, name, username FROM users WHERE user_id = ?');
const insertUser = db.prepare(`INSERT INTO users
  (user_id, name, username, password_hash, created_at) VALUES (?, ?, ?, ?, ?)`);
const insertSession = db.prepare('INSERT INTO user_sessions (session_id, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)');
const findSession = db.prepare(`SELECT users.user_id, users.name, users.username, user_sessions.session_id, user_sessions.expires_at
 FROM user_sessions JOIN users ON users.user_id = user_sessions.user_id
 WHERE user_sessions.session_id = ? AND user_sessions.expires_at > ? AND users.username IS NOT NULL`);
const deleteSession = db.prepare('DELETE FROM user_sessions WHERE session_id = ?');
const deleteUserSessions = db.prepare('DELETE FROM user_sessions WHERE user_id = ? AND session_id != ?');
const clearExpired = db.prepare('DELETE FROM user_sessions WHERE expires_at <= ?');
const friendList = db.prepare(`SELECT users.user_id, users.name, users.username
 FROM friendships JOIN users ON users.user_id = friendships.friend_id
 WHERE friendships.user_id = ? ORDER BY users.name COLLATE NOCASE`);
const insertFriendship = db.prepare('INSERT OR IGNORE INTO friendships (user_id, friend_id, created_at) VALUES (?, ?, ?)');
const deleteFriendships = db.prepare('DELETE FROM friendships WHERE (user_id = ? AND friend_id = ?) OR (user_id = ? AND friend_id = ?)');

export function publicUser(user) {
  return { id: user.user_id, name: user.name, username: user.username };
}
export function lookupUser(id) { return byId.get(id); }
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
  insertUser.run(user_id, name, username, password_hash, Date.now());
  return { user_id, name, username };
}
export async function loginUser(username, password) {
  const user = byUsername.get(username);
  // Burn comparable password-hashing time for unknown usernames.
  if (!user) {
    await scrypt(password, '00000000000000000000000000000000', 64);
    return null;
  }
  return await verifyPassword(password, user.password_hash) ? user : null;
}
function hashToken(token) { return createHash('sha256').update(token).digest('hex'); }
export function csrfForToken(token) { return createHash('sha256').update(`chatterbox-csrf:${token}`).digest('hex'); }
export function createSession(user) {
  const token = randomBytes(32).toString('base64url');
  const now = Date.now();
  insertSession.run(hashToken(token), user.user_id, now, now + SESSION_DURATION_MS);
  return { token, expiresAt: now + SESSION_DURATION_MS, csrfToken: csrfForToken(token) };
}
export function authenticateRequest(req) {
  const cookies = String(req.headers.cookie || '').split(';').map((pair) => pair.trim());
  const item = cookies.find((pair) => pair.startsWith('cb_session='));
  const token = item ? item.slice('cb_session='.length) : '';
  if (!/^[a-zA-Z0-9_-]{43}$/.test(token)) return null;
  const session = findSession.get(hashToken(token), Date.now());
  return session ? { ...publicUser(session), sessionId: session.session_id, expiresAt: session.expires_at, csrfToken: csrfForToken(token) } : null;
}
export function invalidateSession(id) { deleteSession.run(id); }
export function invalidateOtherSessions(userId, keepSessionId = '') { deleteUserSessions.run(userId, keepSessionId); }
export function friendsOf(userId) { return friendList.all(userId); }
export function addFriend(userId, friendId) {
  if (!userId || !friendId || userId === friendId) return;
  const now = Date.now();
  // Friendships are mutual, so store both directions.
  db.exec('BEGIN');
  try {
    insertFriendship.run(userId, friendId, now);
    insertFriendship.run(friendId, userId, now);
    db.exec('COMMIT');
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw error;
  }
}
export function removeFriend(userId, friendId) {
  if (!userId || !friendId) return;
  deleteFriendships.run(userId, friendId, friendId, userId);
}
export function cleanupSessions() { clearExpired.run(Date.now()); }

export function sessionActive(id) { return Boolean(db.prepare('SELECT 1 FROM user_sessions WHERE session_id=? AND expires_at>?').get(id,Date.now())); }

const getState = db.prepare('SELECT value FROM app_state WHERE key = ?');
const putState = db.prepare(`INSERT INTO app_state(key, value, updated_at) VALUES (?, ?, ?)
  ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at`);
export function loadAppState(key) {
  try { const row = getState.get(key); return row ? JSON.parse(row.value) : null; } catch { return null; }
}
export function saveAppState(key, value) {
  try { putState.run(key, JSON.stringify(value), Date.now()); } catch { /* best effort; keep serving */ }
}
