// The bell = requests that need the person's action (read live, so they never go stale)
// + unread updates such as "your request was approved".
// Whoever has to act is counted: approvers, Finance, Admin, and the requester (submit the amount spent, confirm a
// reimbursement, return unspent money, or edit a returned request).
const R = require('./requests');

const ROLE_STATUSES = {
  AM: ['PENDING_APPROVAL', 'PENDING_AMOUNT_REVIEW'],
  GM: ['PENDING_APPROVAL', 'PENDING_GM', 'PENDING_AMOUNT_REVIEW'],
  FIN: ['PENDING_FINANCE', 'PENDING_LIQ_REVIEW'],
  ADMIN: ['PENDING_RELEASE', 'PENDING_TOPUP', 'PENDING_CONFIRM'],
};

async function todo(pool, user) {
  const statuses = ROLE_STATUSES[user.role] || [];
  const parts = [], params = [];
  // The requester: submit the amount spent, confirm a reimbursement, return unspent money, edit a returned request.
  if (R.REQUESTER_ROLES.includes(user.role)) { parts.push("(r.status IN ('RELEASED','RETURNED','PENDING_RECEIPT','PENDING_RETURN') AND r.requester_id = ?)"); params.push(user.id); }
  if (statuses.length) {
    parts.push("(r.status IN (?) AND (r.approver_id = ? OR ? IN ('GM','FIN','ADMIN')) AND (r.status NOT IN ('PENDING_GM','PENDING_AMOUNT_REVIEW') OR ? <> 'GM' OR u.ag_no IS NULL OR u.ag_no = ?))");
    params.push(statuses, user.id, user.role, user.role, user.ag == null ? null : user.ag);
  }
  if (!parts.length) return [];
  const [rows] = await pool.query(
    `SELECT r.id, r.ref_no, r.jo_no, r.project_name, r.request_type, r.total, r.status, r.requester_id, r.approver_id, r.return_remarks, r.created_at,
       u.full_name AS requester_name, u.ag_no AS requester_ag, u.role AS requester_role, a.role AS approver_role
     FROM requests r JOIN users u ON u.id = r.requester_id LEFT JOIN users a ON a.id = r.approver_id
     WHERE ${parts.join(' OR ')} ORDER BY r.id DESC LIMIT 200`, params);
  return rows.filter((r) => R.needsMyAction(user, r));
}

module.exports = { todo };
