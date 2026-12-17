// Upgrade for an existing database (safe to run again): WEBADMIN role, frozen, attachments, PENDING_GM,
// LIQUIDATED, projects (JO No. / project name / AG No.), JB reference numbers and notifications.
// Accounts that were Admin until now managed users, so they become Web Admin (only if no Web Admin exists yet).
// After this, the Web Admin gives the Admin role to whoever releases budgets. Safe to run twice.
require('dotenv').config();
const pool = require('../config/db');
const R = require('../lib/requests');

const STATUS_ALL = "ENUM('PENDING_AE','PENDING_APPROVAL','PENDING_GM','PENDING_FINANCE','PENDING_RELEASE','RELEASED','PENDING_AMOUNT_REVIEW','PENDING_LIQ_REVIEW','LIQUIDATED','PENDING_TOPUP','PENDING_RECEIPT','PENDING_RETURN','PENDING_CONFIRM','RETURNED','CLOSED')";
const STATUS_NOW = "ENUM('PENDING_APPROVAL','PENDING_GM','PENDING_FINANCE','PENDING_RELEASE','RELEASED','PENDING_AMOUNT_REVIEW','PENDING_LIQ_REVIEW','LIQUIDATED','PENDING_TOPUP','PENDING_RECEIPT','PENDING_RETURN','PENDING_CONFIRM','RETURNED','CLOSED')";

// ---- December 2026: requester liquidation, Budget Balance, activity date and 30-day aging (same as migrations/2026-12-requester-liquidation.sql) ----
async function requesterLiquidation(hasCol) {
  const hasIndex = async (table, name) => (await pool.query(
    'SELECT COUNT(*) AS n FROM information_schema.statistics WHERE table_schema = DATABASE() AND table_name = ? AND index_name = ?', [table, name]))[0][0].n > 0;
  // Account Manager and General Manager requests have no first-level approver; the aging check writes history as the system.
  await pool.query('ALTER TABLE requests MODIFY approver_id INT UNSIGNED NULL');
  await pool.query('ALTER TABLE request_history MODIFY actor_id INT UNSIGNED NULL');
  if (!(await hasCol('requests', 'activity_date'))) await pool.query('ALTER TABLE requests ADD COLUMN activity_date DATE NULL AFTER liquidator_id');
  if (!(await hasCol('requests', 'liq_approved_amount'))) await pool.query('ALTER TABLE requests ADD COLUMN liq_approved_amount DECIMAL(14,2) NULL AFTER liq_submitted_at');
  if (!(await hasCol('requests', 'liq_approved_at'))) await pool.query('ALTER TABLE requests ADD COLUMN liq_approved_at TIMESTAMP NULL AFTER liq_approved_amount');
  if (!(await hasCol('requests', 'aging_from'))) await pool.query('ALTER TABLE requests ADD COLUMN aging_from DATETIME NULL AFTER liq_approved_at');
  if (!(await hasCol('requests', 'aging_warned'))) await pool.query('ALTER TABLE requests ADD COLUMN aging_warned TINYINT(1) NOT NULL DEFAULT 0 AFTER aging_from');
  if (!(await hasIndex('requests', 'idx_requests_aging'))) await pool.query('ALTER TABLE requests ADD KEY idx_requests_aging (status, aging_from)');
  if (!(await hasCol('projects', 'total_budget'))) await pool.query('ALTER TABLE projects ADD COLUMN total_budget DECIMAL(14,2) NULL AFTER ag_no');

  // The AE review step is gone: requests waiting for an AE move to their Account Manager.
  const [ae] = await pool.query("SELECT id FROM requests WHERE status = 'PENDING_AE'");
  for (const r of ae) {
    await pool.query("UPDATE requests SET status = 'PENDING_APPROVAL', ae_reviewer_id = NULL, updated_at = updated_at WHERE id = ? AND status = 'PENDING_AE'", [r.id]);
    await pool.query("INSERT INTO request_history (request_id, actor_id, action, remarks) VALUES (?, NULL, 'AE_MOVED', 'The Account Executive review step was removed. The request moved to its Account Manager.')", [r.id]);
  }
  if (ae.length) console.log(`${ae.length} request(s) waiting for an AE review moved to their Account Manager.`);
  await pool.query(`ALTER TABLE requests MODIFY status ${STATUS_NOW} NOT NULL DEFAULT 'PENDING_APPROVAL'`);

  // Every request is liquidated by its requester.
  const [lq] = await pool.query('UPDATE requests SET liquidator_id = requester_id, updated_at = updated_at WHERE liquidator_id IS NULL OR liquidator_id <> requester_id');
  if (lq.affectedRows) console.log(`${lq.affectedRows} request(s) now have their requester as liquidator.`);
  // Budget Balance: liquidated requests (and those being settled) count at their final amount; amounts Finance has not
  // confirmed yet count as if the AM already approved them (they stay with Finance).
  const [bb] = await pool.query('UPDATE requests SET liq_approved_amount = liquidated_amount, liq_approved_at = COALESCE(liq_approved_at, updated_at), updated_at = updated_at WHERE liquidated_amount IS NOT NULL AND liq_approved_amount IS NULL');
  const [fr] = await pool.query("UPDATE requests SET liq_approved_amount = liq_submitted_amount, liq_approved_at = COALESCE(liq_approved_at, NOW()), updated_at = updated_at WHERE status = 'PENDING_LIQ_REVIEW' AND liq_approved_amount IS NULL AND liq_submitted_amount IS NOT NULL");
  if (bb.affectedRows || fr.affectedRows) console.log(`Budget Balance: ${bb.affectedRows} liquidated request(s) and ${fr.affectedRows} request(s) waiting for Finance now count in their JO.`);
  // Aging: requests already Released get a fresh 30 days from today.
  const [ag] = await pool.query("UPDATE requests SET aging_from = NOW(), aging_warned = 0, updated_at = updated_at WHERE status = 'RELEASED' AND aging_from IS NULL");
  if (ag.affectedRows) console.log(`${ag.affectedRows} released request(s) get ${R.AGING_DAYS} days from today to submit the amount spent.`);
}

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
  // (every status ever used, so this also works on a database that already has the December requester-liquidation update;
  //  PENDING_AE is removed again further down)
  await pool.query(`ALTER TABLE requests MODIFY status ${STATUS_ALL} NOT NULL DEFAULT 'PENDING_APPROVAL'`);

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
      await pool.query('UPDATE requests SET jo_no = ?, ref_seq = ?, ref_no = ? WHERE id = ?', [jo, seq[jo], `JV ${jo}-${String(seq[jo]).padStart(2, '0')}`, r.id]);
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
  // No two requests may share a JV No. (JV260001 ...): the database refuses a duplicate, and the app then takes the next number.
  const [[uqNo]] = await pool.query("SELECT COUNT(*) AS n FROM information_schema.statistics WHERE table_schema = DATABASE() AND table_name = 'requests' AND index_name = 'uq_requests_ref_no'");
  if (uqNo.n === 0) await pool.query('ALTER TABLE requests ADD UNIQUE KEY uq_requests_ref_no (ref_no)');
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
  // Liquidation files: the topsheet (Submit amount) or the proof of the returned money / reimbursement.
  if (!(await hasCol('liquidation_receipts', 'kind'))) await pool.query("ALTER TABLE liquidation_receipts ADD COLUMN kind ENUM('topsheet','proof') NOT NULL DEFAULT 'topsheet' AFTER uploaded_by");
  const [proofs] = await pool.query(`UPDATE liquidation_receipts l SET l.kind = 'proof' WHERE l.kind = 'topsheet' AND EXISTS (
    SELECT 1 FROM request_history h WHERE h.request_id = l.request_id AND h.action IN ('BALANCE_RETURNED','REIMBURSED')
      AND ABS(TIMESTAMPDIFF(SECOND, h.created_at, l.created_at)) <= 5)`);
  if (proofs.affectedRows) console.log(`${proofs.affectedRows} proof file(s) moved out of the liquidation topsheet.`);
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
  const [short] = await pool.query("UPDATE requests SET ref_no = CONCAT('JV', SUBSTRING(ref_no, 5)), updated_at = updated_at WHERE ref_no REGEXP '^JV20[0-9]{6,}$'");
  await pool.query("UPDATE notifications SET message = REGEXP_REPLACE(message, 'JV20([0-9]{6})', 'JV$1') WHERE message REGEXP 'JV20[0-9]{6}'");
  if (short.affectedRows) console.log(`${short.affectedRows} JV No(s). shortened to the two-digit year (JV260001).`);
  await requesterLiquidation(hasCol);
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
