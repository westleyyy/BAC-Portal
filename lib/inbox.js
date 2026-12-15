// The bell = requests that need the person's action (read live, so they never go stale)
// + unread updates such as "your request was approved".
const R = require('./requests');

const ROLE_STATUSES = { AM: ['PENDING_APPROVAL'], GM: ['PENDING_APPROVAL', 'PENDING_GM'], FIN: ['PENDING_FINANCE', 'PENDING_LIQ_REVIEW', 'PENDING_CONFIRM'], ADMIN: ['PENDING_RELEASE', 'PENDING_TOPUP'] };

async function todo(pool, user) {
  const statuses = ROLE_STATUSES[user.role] || [];
  const parts = [], params = [];
  if (R.REQUESTER_ROLES.includes(user.role)) { parts.push("(r.status IN ('RETURNED','PENDING_RECEIPT','PENDING_RETURN') AND r.requester_id = ?)"); params.push(user.id); }
  // The assigned liquidator (or the requester, when nobody was picked) submits the liquidation.
  parts.push("(r.status = 'RELEASED' AND COALESCE(r.liquidator_id, r.requester_id) = ?)"); params.push(user.id);
  // An Account Executive reviews the Project Supervisor / Base Leader requests sent to them.
  if (user.role === 'AE') { parts.push("(r.status = 'PENDING_AE' AND r.ae_reviewer_id = ?)"); params.push(user.id); }
  if (statuses.length) {
    parts.push("(r.status IN (?) AND (r.approver_id = ? OR ? IN ('GM','FIN','ADMIN')) AND (r.status <> 'PENDING_GM' OR u.ag_no IS NULL OR u.ag_no = ?))");
    params.push(statuses, user.id, user.role, user.ag == null ? null : user.ag);
  }
  const [rows] = await pool.query(
    `SELECT r.id, r.ref_no, r.jo_no, r.project_name, r.request_type, r.total, r.status, r.requester_id, r.approver_id, r.ae_reviewer_id, r.liquidator_id, r.return_remarks, r.created_at, u.full_name AS requester_name, u.ag_no AS requester_ag
     FROM requests r JOIN users u ON u.id = r.requester_id WHERE ${parts.join(' OR ')} ORDER BY r.id DESC LIMIT 200`, params);
  return rows.filter((r) => R.needsMyAction(user, r));
}

module.exports = { todo };
