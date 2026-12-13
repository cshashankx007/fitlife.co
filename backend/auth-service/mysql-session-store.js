const session = require("express-session");

class MysqlSessionStore extends session.Store {
  constructor(pool) {
    super();
    this.pool = pool;
  }

  get(sessionId, callback) {
    this.pool.execute(
      "SELECT data FROM client_sessions WHERE session_id = ? AND expires > ? LIMIT 1",
      [sessionId, Math.floor(Date.now() / 1000)],
    ).then(([rows]) => {
      if (rows.length === 0) {
        callback(null, null);
        return;
      }
      callback(null, JSON.parse(rows[0].data));
    }).catch(callback);
  }

  set(sessionId, sessionData, callback) {
    const expiresAt = sessionData.cookie && sessionData.cookie.expires
      ? new Date(sessionData.cookie.expires).getTime()
      : Date.now() + 8 * 60 * 60 * 1000;
    this.pool.execute(
      `INSERT INTO client_sessions (session_id, expires, data)
       VALUES (?, ?, ?)
       ON DUPLICATE KEY UPDATE expires = VALUES(expires), data = VALUES(data)`,
      [sessionId, Math.ceil(expiresAt / 1000), JSON.stringify(sessionData)],
    ).then(() => callback && callback(null)).catch((error) => callback && callback(error));
  }

  touch(sessionId, sessionData, callback) {
    const expiresAt = sessionData.cookie && sessionData.cookie.expires
      ? new Date(sessionData.cookie.expires).getTime()
      : Date.now() + 8 * 60 * 60 * 1000;
    this.pool.execute(
      "UPDATE client_sessions SET expires = ? WHERE session_id = ?",
      [Math.ceil(expiresAt / 1000), sessionId],
    ).then(() => callback && callback(null)).catch((error) => callback && callback(error));
  }

  destroy(sessionId, callback) {
    this.pool.execute(
      "DELETE FROM client_sessions WHERE session_id = ?",
      [sessionId],
    ).then(() => callback && callback(null)).catch((error) => callback && callback(error));
  }

  pruneExpired() {
    return this.pool.execute(
      "DELETE FROM client_sessions WHERE expires <= ?",
      [Math.floor(Date.now() / 1000)],
    );
  }
}

module.exports = MysqlSessionStore;
