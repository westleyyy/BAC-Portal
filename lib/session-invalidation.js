const pool = require('../config/db');

async function invalidateUserSessions(userId, exceptSessionId, db = pool) {
  const params = [String(userId)];
  let sql = "DELETE FROM sessions WHERE JSON_UNQUOTE(JSON_EXTRACT(data, '$.userId')) = ?";
  if (exceptSessionId) {
    sql += ' AND session_id <> ?';
    params.push(exceptSessionId);
  }
  return db.query(sql, params);
}

module.exports = { invalidateUserSessions };
