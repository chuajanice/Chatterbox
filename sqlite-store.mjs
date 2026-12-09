import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import { resolveDatabasePath, migrate, SCHEMA_VERSION } from './db-migrations.mjs';

function openDb() {
  const databasePath = resolveDatabasePath();
  if (!fs.existsSync(databasePath)) migrate(databasePath);

  const db = new DatabaseSync(databasePath);
  db.exec('PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON');
  const hasTable = db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?");
  const version = hasTable.get('schema_info')
    ? db.prepare('SELECT MAX(version) AS version FROM schema_info').get().version
    : 0;
  // Some version-3 databases already have app_state from a previous server startup.
  if ((version === 3 || version === SCHEMA_VERSION) && hasTable.get('app_state')) return db;

  db.close();
  if (version > SCHEMA_VERSION) throw new Error('Unsupported future database schema');
  throw new Error('Database migration required: run "npm run db:migrate" before starting.');
}


export function createSqliteStore() {
  const db = openDb();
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

  const getState = db.prepare('SELECT value FROM app_state WHERE key = ?');
  const putState = db.prepare(`INSERT INTO app_state(key, value, updated_at) VALUES (?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at`);
  return {
    userByName: (name) => byUsername.get(name),
    lookupUser: (id) => byId.get(id),
    insertUser: (...args) => insertUser.run(...args),
    insertSession: (...args) => insertSession.run(...args),
    findSession: (id, now) => findSession.get(id, now),
    revokeSession: (id) => deleteSession.run(id),
    revokeOtherSessions: (userId, sessionId) => deleteUserSessions.run(userId, sessionId),
    removeExpired: (now) => clearExpired.run(now),
    sessionActive: (id, now) => Boolean(findSession.get(id, now)),
    friendsOf: (id) => friendList.all(id),
    addFriend(userId, friendId, now) {
      db.exec('BEGIN');
      try {
        insertFriendship.run(userId, friendId, now);
        insertFriendship.run(friendId, userId, now);
        db.exec('COMMIT');
      } catch (error) {
        if (db.isTransaction) db.exec('ROLLBACK');
        throw error;
      }
    },
    removeFriend: (userId, friendId) => deleteFriendships.run(userId, friendId, friendId, userId),
    loadState(key) {
      try {
        const row = getState.get(key);
        return row ? JSON.parse(row.value) : null;
      } catch {
        return null;
      }
    },
    saveState: (key, value) => putState.run(key, JSON.stringify(value), Date.now()),
    close: () => db.close(),
  };
}
