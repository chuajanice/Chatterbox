import { acquireWriter, connectMysql, createMysqlPool, epoch, sqlDate, transaction } from './mysql-connection.mjs';
import { MysqlChatState } from './mysql-chat-state.mjs';

const pair = (first, second) => [first, second].sort();

export async function createMysqlStore() {
  const writer = await connectMysql();
  const pool = createMysqlPool();
  try {
    await acquireWriter(writer);
    const [users] = await pool.query('SELECT user_id, display_name AS name, username FROM users WHERE disabled_at IS NULL');
    const [friendships] = await pool.query('SELECT user_low_id, user_high_id FROM friendships');
    const profiles = new Map(users.map((user) => [user.user_id, user]));
    const friends = new Map();
    const activeSessions = new Map();

    function updateFriendship(first, second, add) {
      for (const [user, friend] of [[first, second], [second, first]]) {
        let entries = friends.get(user);
        if (!entries && add) friends.set(user, entries = new Set());
        if (add) entries.add(friend);
        else entries?.delete(friend);
      }
    }
    for (const row of friendships) updateFriendship(row.user_low_id, row.user_high_id, true);

    const chat = new MysqlChatState(writer);
    await writer.query(`UPDATE calls SET state = 'interrupted', ended_at = GREATEST(created_at, UTC_TIMESTAMP(3))
      WHERE state IN ('ringing', 'active') AND ended_at IS NULL`);
    const initial = await chat.read();
    chat.previous = structuredClone(initial);
    let pending = Promise.resolve();

    return {
      lookupUser: (id) => profiles.get(id),
      async userByName(username) {
        const [[user]] = await pool.execute(
          'SELECT user_id, display_name AS name, username, password_hash FROM users WHERE username = ? AND disabled_at IS NULL', [username]);
        return user;
      },
      async insertUser(id, name, username, hash, now) {
        await pool.execute(
          'INSERT INTO users (user_id, display_name, username, password_hash, created_at) VALUES (?, ?, ?, ?, ?)',
          [id, name, username, hash, sqlDate(now)]);
        profiles.set(id, { user_id: id, name, username });
      },
      async insertSession(id, userId, now, expiresAt) {
        await pool.execute('INSERT INTO user_sessions VALUES (?, ?, ?, ?)', [Buffer.from(id, 'hex'), userId, sqlDate(now), sqlDate(expiresAt)]);
      },
      async findSession(id, now) {
        const [[row]] = await pool.execute(`SELECT u.user_id, u.display_name AS name, u.username, s.expires_at
          FROM user_sessions s JOIN users u USING (user_id)
          WHERE s.token_hash = ? AND s.expires_at > ? AND u.username IS NOT NULL AND u.disabled_at IS NULL`,
          [Buffer.from(id, 'hex'), sqlDate(now)]);
        if (!row) {
          activeSessions.delete(id);
          return null;
        }
        const expiresAt = epoch(row.expires_at);
        activeSessions.set(id, { userId: row.user_id, expiresAt });
        return { ...row, session_id: id, expires_at: expiresAt };
      },
      sessionActive: (id, now) => (activeSessions.get(id)?.expiresAt || 0) > now,
      async revokeSession(id) {
        activeSessions.delete(id);
        await pool.execute('DELETE FROM user_sessions WHERE token_hash = ?', [Buffer.from(id, 'hex')]);
        activeSessions.delete(id);
      },
      async revokeOtherSessions(userId, keep) {
        const clear = () => {
          for (const [id, entry] of activeSessions) {
            if (entry.userId === userId && id !== keep) activeSessions.delete(id);
          }
        };
        clear();
        await pool.execute('DELETE FROM user_sessions WHERE user_id = ? AND token_hash <> ?', [userId, Buffer.from(keep, 'hex')]);
        clear();
      },
      async removeExpired(now) {
        await pool.execute('DELETE FROM user_sessions WHERE expires_at <= ?', [sqlDate(now)]);
        for (const [id, entry] of activeSessions) {
          if (entry.expiresAt <= now) activeSessions.delete(id);
        }
      },
      friendsOf(id) {
        return [...(friends.get(id) || [])].map((friend) => profiles.get(friend)).filter(Boolean)
          .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
      },
      async addFriend(first, second, now) {
        await pool.execute(`INSERT INTO friendships VALUES (?, ?, ?)
          ON DUPLICATE KEY UPDATE created_at = friendships.created_at`, [...pair(first, second), sqlDate(now)]);
        updateFriendship(first, second, true);
      },
      async removeFriend(first, second) {
        await pool.execute('DELETE FROM friendships WHERE user_low_id = ? AND user_high_id = ?', pair(first, second));
        updateFriendship(first, second, false);
      },
      loadState: () => initial,
      saveState(_key, value) {
        const snapshot = structuredClone(value);
        const saved = pending.then(async () => {
          await transaction(writer, () => chat.write(snapshot));
          chat.previous = snapshot;
        });
        // A failed writer stays failed. The HTTP server stops rather than serving uncommitted state.
        pending = saved;
        return saved;
      },
      async close() {
        await pending.catch(() => {});
        await Promise.all([pool.end(), writer.end()]);
      },
    };
  } catch (error) {
    await Promise.allSettled([pool.end(), writer.end()]);
    throw error;
  }
}
