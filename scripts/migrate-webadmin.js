// One-time upgrade for an existing database: adds the WEBADMIN role.
// Accounts that were Admin until now managed users, so they become Web Admin (only if no Web Admin exists yet).
// After this, the Web Admin gives the Admin role to whoever releases budgets. Safe to run twice.
require('dotenv').config();
const pool = require('../config/db');

(async () => {
  await pool.query("ALTER TABLE users MODIFY role ENUM('AE','AM','GM','FIN','ADMIN','WEBADMIN') NOT NULL DEFAULT 'AE'");
  const [[col]] = await pool.query("SELECT COUNT(*) AS n FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'users' AND column_name = 'frozen'");
  if (col.n === 0) {
    await pool.query('ALTER TABLE users ADD COLUMN frozen TINYINT(1) NOT NULL DEFAULT 0 AFTER approved');
    console.log('Added the "frozen" column to users.');
  }
  await pool.query(`CREATE TABLE IF NOT EXISTS request_attachments (
    id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    request_id INT UNSIGNED NOT NULL,
    stored_name VARCHAR(64) NOT NULL,
    original_name VARCHAR(100) NOT NULL,
    size_bytes INT UNSIGNED NOT NULL DEFAULT 0,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    KEY idx_att_request (request_id),
    KEY idx_att_file (stored_name),
    CONSTRAINT fk_att_request FOREIGN KEY (request_id) REFERENCES requests (id) ON DELETE CASCADE
  ) ENGINE=InnoDB`);
  const [[ty]] = await pool.query("SELECT COLUMN_TYPE AS t FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'requests' AND column_name = 'request_type'");
  if (ty && /Cash Advance|Reimbursement/.test(ty.t)) {
    await pool.query("ALTER TABLE requests MODIFY request_type ENUM('Budget Request','Cash Advance','Reimbursement','Payment Request') NOT NULL");
    const [m] = await pool.query("UPDATE requests SET request_type = 'Payment Request' WHERE request_type IN ('Cash Advance','Reimbursement')");
    await pool.query("ALTER TABLE requests MODIFY request_type ENUM('Budget Request','Payment Request') NOT NULL");
    console.log(`Request types are now Budget Request / Payment Request (${m.affectedRows} old request(s) became Payment Request).`);
  }
  // Account Manager approvals now also go through a General Manager (new status PENDING_GM)
  await pool.query("ALTER TABLE requests MODIFY status ENUM('PENDING_APPROVAL','PENDING_GM','PENDING_FINANCE','PENDING_RELEASE','RELEASED','RETURNED') NOT NULL DEFAULT 'PENDING_APPROVAL'");
  const [[w]] = await pool.query("SELECT COUNT(*) AS n FROM users WHERE role = 'WEBADMIN'");
  if (w.n === 0) {
    const [r] = await pool.query("UPDATE users SET role = 'WEBADMIN' WHERE role = 'ADMIN'");
    console.log(`Done. ${r.affectedRows} existing Admin account(s) are now Web Admin.`);
  } else {
    console.log('Done. A Web Admin already exists, so no accounts were changed.');
  }
  await pool.end();
})().catch((e) => { console.error(e.message); process.exit(1); });
