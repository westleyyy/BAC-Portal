// Upgrade for an existing database (safe to run again): WEBADMIN role, frozen, attachments, PENDING_GM,
// LIQUIDATED, projects (JO No. / project name / AG No.), JB reference numbers and notifications.
// Accounts that were Admin until now managed users, so they become Web Admin (only if no Web Admin exists yet).
// After this, the Web Admin gives the Admin role to whoever releases budgets. Safe to run twice.
require('dotenv').config();
const pool = require('../config/db');
const R = require('../lib/requests');

(async () => {
  await pool.query("ALTER TABLE users MODIFY role ENUM('AE','LOG','PUR','PS','BL','AM','GM','FIN','ADMIN','WEBADMIN') NOT NULL DEFAULT 'AE'");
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
  // Statuses: PENDING_GM (Account Manager approvals also go through a General Manager) and LIQUIDATED (Finance, after release)
  await pool.query("ALTER TABLE requests MODIFY status ENUM('PENDING_AE','PENDING_APPROVAL','PENDING_GM','PENDING_FINANCE','PENDING_RELEASE','RELEASED','PENDING_LIQ_REVIEW','LIQUIDATED','PENDING_TOPUP','PENDING_RECEIPT','PENDING_RETURN','PENDING_CONFIRM','RETURNED') NOT NULL DEFAULT 'PENDING_APPROVAL'");

  // ---- JO No. / project name / AG No., reference numbers and notifications ----
  const hasCol = async (table, col) => (await pool.query(
    'SELECT COUNT(*) AS n FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = ? AND column_name = ?', [table, col]))[0][0].n > 0;
  if (!(await hasCol('users', 'ag_no'))) { await pool.query('ALTER TABLE users ADD COLUMN ag_no TINYINT UNSIGNED NULL AFTER frozen'); console.log('Added AG No. to users.'); }
  if (!(await hasCol('requests', 'project_name'))) await pool.query("ALTER TABLE requests ADD COLUMN project_name VARCHAR(150) NOT NULL DEFAULT '' AFTER jo_no");
  if (!(await hasCol('requests', 'ref_seq'))) await pool.query('ALTER TABLE requests ADD COLUMN ref_seq SMALLINT UNSIGNED NULL AFTER project_name');
  if (!(await hasCol('requests', 'ref_no'))) {
    await pool.query('ALTER TABLE requests ADD COLUMN ref_no VARCHAR(40) NULL AFTER ref_seq');
    // Give existing requests that have a JO number a JB reference (JB 3000-01). The rest keep BR-001.
    const [old] = await pool.query("SELECT id, jo_no FROM requests WHERE jo_no <> '' ORDER BY id");
    const seq = {};
    let n = 0;
    for (const r of old) {
      const jo = R.normalizeJo(r.jo_no);
      if (!jo) continue;
      seq[jo] = (seq[jo] || 0) + 1;
      await pool.query('UPDATE requests SET jo_no = ?, ref_seq = ?, ref_no = ? WHERE id = ?', [jo, seq[jo], R.makeRef(jo, seq[jo]), r.id]);
      n++;
    }
    console.log(`Added reference numbers. ${n} existing request(s) now have a JB reference.`);
  }
  // Liquidation: the amount Finance entered and the balance (released budget - liquidated amount)
  if (!(await hasCol('requests', 'liquidated_amount'))) await pool.query('ALTER TABLE requests ADD COLUMN liquidated_amount DECIMAL(14,2) NULL AFTER return_remarks');
  if (!(await hasCol('requests', 'balance'))) await pool.query('ALTER TABLE requests ADD COLUMN balance DECIMAL(14,2) NULL AFTER liquidated_amount');
  // JO numbers are now just the number ("JB 3000" -> "3000"). Reference numbers such as "JB 3000-01" stay as they are.
  const [jb] = await pool.query("SELECT id, jo_no FROM projects WHERE jo_no REGEXP '^[Jj][Bb]'");
  for (const j of jb) {
    const plain = R.normalizeJo(j.jo_no);
    if (!plain) continue;
    try { await pool.query('UPDATE projects SET jo_no = ? WHERE id = ?', [plain, j.id]); } catch (e) { console.log(`Could not rename ${j.jo_no} to ${plain}: ${e.code || e.message} (is it already in the list?)`); }
  }
  const [rq] = await pool.query("UPDATE requests SET jo_no = TRIM(SUBSTRING(jo_no, 3)) WHERE jo_no REGEXP '^[Jj][Bb][[:space:]-]*[0-9]+$'");
  if (jb.length || rq.affectedRows) console.log(`JO numbers are now numbers only (${jb.length} project(s), ${rq.affectedRows} request(s) updated).`);
  const [[uq]] = await pool.query("SELECT COUNT(*) AS n FROM information_schema.statistics WHERE table_schema = DATABASE() AND table_name = 'requests' AND index_name = 'uq_requests_ref'");
  if (uq.n === 0) await pool.query('ALTER TABLE requests ADD UNIQUE KEY uq_requests_ref (jo_no, ref_seq)');
  await pool.query(`CREATE TABLE IF NOT EXISTS projects (
    id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    jo_no VARCHAR(30) NOT NULL,
    project_name VARCHAR(150) NOT NULL,
    ag_no TINYINT UNSIGNED NOT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE KEY uq_projects_jo (jo_no),
    KEY idx_projects_ag (ag_no)
  ) ENGINE=InnoDB`);
  await pool.query(`CREATE TABLE IF NOT EXISTS notifications (
    id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    user_id INT UNSIGNED NOT NULL,
    request_id INT UNSIGNED NULL,
    message VARCHAR(255) NOT NULL,
    is_read TINYINT(1) NOT NULL DEFAULT 0,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    KEY idx_notif_user (user_id, is_read),
    CONSTRAINT fk_notif_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE,
    CONSTRAINT fk_notif_request FOREIGN KEY (request_id) REFERENCES requests (id) ON DELETE CASCADE
  ) ENGINE=InnoDB`);
  // ---- New roles, AE review, assigned liquidator, liquidation receipts, JO No. history (see migrations/2026-12-approvals-liquidation.sql) ----
  const hasFk = async (table, name) => (await pool.query(
    'SELECT COUNT(*) AS n FROM information_schema.table_constraints WHERE table_schema = DATABASE() AND table_name = ? AND constraint_name = ?', [table, name]))[0][0].n > 0;
  if (!(await hasCol('requests', 'ae_reviewer_id'))) await pool.query('ALTER TABLE requests ADD COLUMN ae_reviewer_id INT UNSIGNED NULL AFTER approver_id');
  if (!(await hasCol('requests', 'liquidator_id'))) {
    await pool.query('ALTER TABLE requests ADD COLUMN liquidator_id INT UNSIGNED NULL AFTER ae_reviewer_id');
    const [lq] = await pool.query('UPDATE requests SET liquidator_id = requester_id, updated_at = updated_at WHERE liquidator_id IS NULL');
    console.log(`Added the liquidator column. ${lq.affectedRows} existing request(s) have their requester as liquidator.`);
  }
  if (!(await hasCol('requests', 'liq_submitted_amount'))) await pool.query('ALTER TABLE requests ADD COLUMN liq_submitted_amount DECIMAL(14,2) NULL AFTER return_remarks');
  if (!(await hasCol('requests', 'liq_submitted_at'))) await pool.query('ALTER TABLE requests ADD COLUMN liq_submitted_at TIMESTAMP NULL AFTER liq_submitted_amount');
  if (!(await hasFk('requests', 'fk_requests_ae_reviewer'))) await pool.query('ALTER TABLE requests ADD CONSTRAINT fk_requests_ae_reviewer FOREIGN KEY (ae_reviewer_id) REFERENCES users (id)');
  if (!(await hasFk('requests', 'fk_requests_liquidator'))) await pool.query('ALTER TABLE requests ADD CONSTRAINT fk_requests_liquidator FOREIGN KEY (liquidator_id) REFERENCES users (id)');
  await pool.query(`CREATE TABLE IF NOT EXISTS liquidation_receipts (
    id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    request_id INT UNSIGNED NOT NULL,
    stored_name VARCHAR(64) NOT NULL,
    original_name VARCHAR(100) NOT NULL,
    size_bytes INT UNSIGNED NOT NULL DEFAULT 0,
    uploaded_by INT UNSIGNED NOT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    KEY idx_receipts_request (request_id),
    KEY idx_receipts_file (stored_name),
    CONSTRAINT fk_receipts_request FOREIGN KEY (request_id) REFERENCES requests (id) ON DELETE CASCADE,
    CONSTRAINT fk_receipts_user FOREIGN KEY (uploaded_by) REFERENCES users (id)
  ) ENGINE=InnoDB`);
  await pool.query(`CREATE TABLE IF NOT EXISTS jo_history (
    id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    old_jo VARCHAR(30) NOT NULL,
    new_jo VARCHAR(30) NOT NULL,
    actor_id INT UNSIGNED NOT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    KEY idx_jo_history_actor (actor_id),
    CONSTRAINT fk_jo_history_actor FOREIGN KEY (actor_id) REFERENCES users (id)
  ) ENGINE=InnoDB`);
  const [jv] = await pool.query("UPDATE requests SET ref_no = CONCAT('JV', SUBSTRING(ref_no, 3)), updated_at = updated_at WHERE ref_no LIKE 'JB %' OR ref_no LIKE 'BR-%'");
  if (jv.affectedRows) console.log(`${jv.affectedRows} reference number(s) renamed to JV.`);
  // "Needs your action" items are now read live by the bell. Old stored copies would be counted twice, so mark them read once.
  await pool.query(`UPDATE notifications SET is_read = 1 WHERE is_read = 0 AND (message LIKE '%needs your approval%' OR message LIKE '%needs General Manager approval%'
    OR message LIKE '%is ready for Finance review%' OR message LIKE '%is ready for budget release%' OR message LIKE '%was resubmitted%'
    OR message LIKE '%ready to liquidate%' OR message LIKE '%was returned%')`);
  const [[w]] = await pool.query("SELECT COUNT(*) AS n FROM users WHERE role = 'WEBADMIN'");
  if (w.n === 0) {
    const [r] = await pool.query("UPDATE users SET role = 'WEBADMIN' WHERE role = 'ADMIN'");
    console.log(`Done. ${r.affectedRows} existing Admin account(s) are now Web Admin.`);
  } else {
    console.log('Done. A Web Admin already exists, so no accounts were changed.');
  }
  await pool.end();
})().catch((e) => { console.error(e.message); process.exit(1); });
