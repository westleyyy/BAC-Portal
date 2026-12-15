// Request workflow rules. Pure functions (no database), so they can be unit-tested.
const TYPES = ['Budget Request', 'Payment Request'];
const CATEGORIES = [
  'Allowances & Miscellaneous', 'Manpower', 'Materials & Supplies', 'Vehicle Hire',
  'Venue Fee', 'Travel & Accommodations', 'Freight & Warehousing', 'Equipments',
];
const STATUS = {
  PENDING_AE: 'Pending AE review',
  PENDING_APPROVAL: 'Pending approval',
  PENDING_GM: 'Pending GM approval',
  PENDING_FINANCE: 'Pending Finance',
  PENDING_RELEASE: 'Pending release',
  RELEASED: 'Released',
  PENDING_LIQ_REVIEW: 'Liquidation submitted',
  LIQUIDATED: 'Liquidated',
  PENDING_TOPUP: 'Pending reimbursement',
  PENDING_RECEIPT: 'Pending receipt',
  PENDING_RETURN: 'Pending balance return',
  PENDING_CONFIRM: 'Pending Finance confirmation',
  RETURNED: 'Returned',
};
const AG_GROUPS = [3, 4, 5, 6];
// After Finance liquidates, a balance may still have to be settled:
//   balance = released budget - liquidated amount
//   zero      -> done (Liquidated)
//   negative  -> overspent: Finance -> Admin reimburses the difference -> Requester confirms receipt -> Liquidated
//   positive  -> unspent:   Finance -> Requester returns it     -> Finance confirms receipt  -> Liquidated
const SETTLING = ['PENDING_TOPUP', 'PENDING_RECEIPT', 'PENDING_RETURN', 'PENDING_CONFIRM'];
// Released but not liquidated yet: the assigned liquidator still has to submit, or Finance still has to confirm.
const UNLIQUIDATED = ['RELEASED', 'PENDING_LIQ_REVIEW'];
const DONE = UNLIQUIDATED.concat(['LIQUIDATED'], SETTLING);          // budget released (liquidated and settling ones still count as released)
const MAX_ITEMS = 20;
// People who see the Account Executive screens. Logistics and Purchasing follow the AE route;
// Project Supervisor and Base Leader requests are first reviewed by an Account Executive.
const AE_LIKE_ROLES = ['AE', 'LOG', 'PUR', 'PS', 'BL'];
const AE_REVIEW_ROLES = ['PS', 'BL'];
const REQUESTER_ROLES = AE_LIKE_ROLES.concat(['AM', 'GM']);
const APPROVER_ROLES = ['AM', 'GM'];
// Who may be picked as the liquidator of a request (people of the requester's own AG group).
const LIQUIDATOR_ROLES = REQUESTER_ROLES;
// ₱50,000 rules (in centavos):
//  - an AE-type requester whose released-but-not-liquidated budgets add up to ₱50,000 or more cannot create a new request;
//  - every request approved by an Account Manager must also be approved by a General Manager (see GM_ONLY_FROM_LIMIT).
const LIMIT_CENTS = 5000000;
// true: an Account Manager's approval of a request under ₱50,000 goes straight to Finance (only ₱50,000+ needs the GM).
// false: every Account Manager approval also goes to a General Manager, whatever the amount (the rule before ₱50,000 existed).
const GM_ONLY_FROM_LIMIT = false;
const needsGm = (totalCents) => !GM_ONLY_FROM_LIMIT || totalCents >= LIMIT_CENTS;
const overLimit = (outstandingCents) => outstandingCents >= LIMIT_CENTS;
const cents = (amount) => Math.round(Number(amount || 0) * 100);
const MAX_ATTACHMENTS = 5;
const PHOTO_NAME_RE = /^[a-f0-9]{32}\.(jpg|png|webp)$/;
const FILE_NAME_RE = /^[a-f0-9]{32}\.(jpg|png|webp|pdf)$/;     // photos and attachments
const PENDING = ['PENDING_AE', 'PENDING_APPROVAL', 'PENDING_GM', 'PENDING_FINANCE', 'PENDING_RELEASE'];
const OPEN = PENDING.concat(SETTLING);          // not finished yet
const SEES_ALL = ['FIN', 'ADMIN', 'GM'];       // these roles can open every request
const settleStatus = (balanceCents) => (balanceCents === 0 ? 'LIQUIDATED' : balanceCents < 0 ? 'PENDING_TOPUP' : 'PENDING_RETURN');
const STAGES = [
  { key: 'PENDING_AE', label: 'Waiting for Account Executive review (Project Supervisor and Base Leader requests)' },
  { key: 'PENDING_APPROVAL', label: 'Waiting for first-level approval (Account Manager or General Manager)' },
  { key: 'PENDING_GM', label: 'Waiting for General Manager approval (after an Account Manager)' },
  { key: 'PENDING_FINANCE', label: 'Waiting for Finance review' },
  { key: 'PENDING_RELEASE', label: 'Waiting for Admin to release the budget' },
];

// Where a request goes after the first-level approver approves it: a General Manager's approval goes straight to Finance;
// an Account Manager's goes to a General Manager (only from ₱50,000 when GM_ONLY_FROM_LIMIT is true).
const afterFirstLevel = (approverRole, totalCents) => (approverRole === 'AM' && needsGm(totalCents) ? 'PENDING_GM' : 'PENDING_FINANCE');
// First status of a new (or resubmitted) request: Project Supervisor and Base Leader requests go to an Account Executive first.
const firstStatus = (requesterRole) => (AE_REVIEW_ROLES.includes(requesterRole) ? 'PENDING_AE' : 'PENDING_APPROVAL');
// The approval route in words, for the details page.
function routeText(r) {
  const steps = [];
  if (r.ae_reviewer_id) steps.push('Account Executive');
  steps.push(r.approver_role === 'AM' ? 'Account Manager' : 'General Manager');
  if (r.approver_role === 'AM' && needsGm(cents(r.total))) steps.push('General Manager');
  return steps.concat(['Finance', 'Admin']).join(', ');
}
// Total released but not liquidated for a list of a person's requests.
const outstandingCents = (rows, userId) => rows
  .filter((r) => r.requester_id === userId && UNLIQUIDATED.includes(r.status))
  .reduce((a, r) => a + cents(r.total), 0);
// The person who liquidates a request: the one the requester picked, or the requester.
const liquidatorOf = (r) => (r.liquidator_id == null ? r.requester_id : r.liquidator_id);

// A JO No. is just the number: "3000". A leading "JB" is dropped ("JB 3000" and "jb3000" both become "3000"). Returns null if it is not a number.
function normalizeJo(v) {
  const m = /^(?:J[BV])?[\s-]*(\d{1,10})$/i.exec(String(v == null ? '' : v).trim());
  return m ? m[1] : null;
}
// The reference number keeps the JB prefix: JO No. 3000 -> JB 3000-01, JB 3000-02 ...
const makeRef = (jo, seq) => `JV ${jo}-${String(seq).padStart(2, '0')}`;
// Reference shown to people: JB 3000-01. Requests made before JO numbers existed keep their old BR-001 style number.
const refNo = (r) => (r && typeof r === 'object' ? (r.ref_no || 'JV-' + String(r.id).padStart(3, '0')) : 'JV-' + String(r).padStart(3, '0'));
const statusClass = (s) => (s === 'RELEASED' || s === 'LIQUIDATED' ? 'ok' : s === 'RETURNED' ? 'no' : s === 'PENDING_APPROVAL' ? '' : 'hot');
const money = (n) => '\u20B1' + Number(n || 0).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmtDate = (d) => new Date(d).toLocaleString('en-PH', { timeZone: 'Asia/Manila', dateStyle: 'medium', timeStyle: 'short' });
const toDecimal = (cents) => (cents / 100).toFixed(2);

// "1,250.50" -> 125050 (whole centavos). Returns null for anything that is not a plain amount.
function toCents(v) {
  const s = String(v == null ? '' : v).trim().replace(/,/g, '');
  if (!/^\d{1,7}(\.\d{1,2})?$/.test(s)) return null;
  const [whole, frac = ''] = s.split('.');
  return Number(whole) * 100 + Number((frac + '00').slice(0, 2));
}

const asArray = (v) => (v === undefined ? [] : Array.isArray(v) ? v : [v]);
const str = (v) => String(v == null ? '' : v).trim();
const blankRow = () => ({ category: '', particular: '', qty: '', unit_cost: '', acc_name: '', designation: '' });

function parseRequestForm(body) {
  const errors = [];
  const type = TYPES.includes(body.request_type) ? body.request_type : null;
  if (!type) errors.push('Choose a request type.');

  const projectId = /^\d{1,10}$/.test(str(body.project_id)) ? Number(body.project_id) : null;
  if (!projectId) errors.push('Choose a JO No.');

  const approverId = /^\d{1,10}$/.test(str(body.approver_id)) ? Number(body.approver_id) : null;
  if (!approverId) errors.push('Select a first-level approver.');
  // Optional ids: the Account Executive reviewer (Project Supervisor / Base Leader) and the assigned liquidator.
  const optId = (v) => (/^\d{1,10}$/.test(str(v)) ? Number(v) : null);
  const aeReviewerId = optId(body.ae_reviewer_id);
  const liquidatorId = optId(body.liquidator_id);

  const purpose = str(body.purpose).replace(/\r\n/g, '\n');
  if (!purpose) errors.push('Add a purpose or justification.');
  else if (purpose.length > 1000) errors.push('Purpose is too long (1000 characters max).');

  const cols = {};
  ['category', 'particular', 'qty', 'unit_cost', 'acc_name', 'designation'].forEach((k) => { cols[k] = asArray(body[k]); });
  const n = cols.category.length;
  if (n < 1 || n > MAX_ITEMS) errors.push(`Add between 1 and ${MAX_ITEMS} expense items.`);

  const rows = [], items = [];
  let totalCents = 0;
  for (let i = 0; i < Math.min(n, MAX_ITEMS); i++) {
    const row = {};
    Object.keys(cols).forEach((k) => { row[k] = str(cols[k][i]); });
    rows.push(row);

    const tag = `Item ${i + 1}: `;
    const before = errors.length;
    if (!CATEGORIES.includes(row.category)) errors.push(tag + 'choose a category.');
    if (!row.particular || row.particular.length > 200) errors.push(tag + 'describe the expense (200 characters max).');
    if (!/^\d{1,6}$/.test(row.qty) || Number(row.qty) < 1) errors.push(tag + 'quantity must be a whole number of at least 1.');
    const unit = toCents(row.unit_cost);
    if (!unit) errors.push(tag + 'enter a unit cost greater than zero.');
    if (row.acc_name.length > 80) errors.push(tag + 'account name is too long.');
    if (row.designation.length > 80) errors.push(tag + 'designation is too long.');
    if (errors.length === before) {
      const line = Number(row.qty) * unit;
      if (line > 99999999999) { errors.push(tag + 'amount is too large.'); continue; }
      totalCents += line;
      items.push({ category: row.category, particular: row.particular, quantity: Number(row.qty), unitCents: unit, lineCents: line, accName: row.acc_name, designation: row.designation });
    }
  }
  return { errors, type, projectId, approverId, aeReviewerId, liquidatorId, purpose, rows, items, totalCents };
}

const fmtSize = (n) => (n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB');

// How many requests are at each pending stage.
const stageCounts = (rows) => STAGES.map((s) => ({ ...s, count: rows.filter((r) => r.status === s.key).length }));

// Account Executive counters: Pending request (total), AM/GM, Finance, Admin.
const AE_CARDS = [
  { key: 'pending', label: 'Pending request', statuses: OPEN },
  { key: 'amgm', label: 'AE/AM/GM', statuses: ['PENDING_AE', 'PENDING_APPROVAL', 'PENDING_GM'] },
  { key: 'finance', label: 'Finance', statuses: ['PENDING_FINANCE', 'PENDING_LIQ_REVIEW', 'PENDING_CONFIRM'] },
  { key: 'admin', label: 'Admin', statuses: ['PENDING_RELEASE', 'PENDING_TOPUP'] },
];
// Cards for Account Manager, General Manager, Finance and Admin. Each opens a list of the matching requests.
const STAFF_CARDS = [
  { key: 'needs', label: 'Needs your action', test: (r) => r.actions.length > 0 },
  { key: 'progress', label: 'In progress', test: (r) => OPEN.includes(r.status) },
  { key: 'released', label: 'Released', test: (r) => DONE.includes(r.status) },
  { key: 'budget', label: 'Budget released', test: (r) => DONE.includes(r.status) },
];
// Which rows belong to a card. Returns null for an unknown card.
function cardRows(key, rows) {
  const ae = AE_CARDS.find((c) => c.key === key);
  if (ae) return { card: ae, rows: rows.filter((r) => ae.statuses.includes(r.status)) };
  const st = STAFF_CARDS.find((c) => c.key === key);
  if (st) return { card: st, rows: rows.filter(st.test) };
  return null;
}

// Plain-words answer to "where is my request?"
function whereIs(r, roleLabels, userId) {
  if (r.status === 'PENDING_AE') return 'Account Executive review: ' + (r.ae_reviewer_id === userId ? 'you' : (r.ae_reviewer_name || 'Account Executive'));
  if (r.status === 'PENDING_APPROVAL') {
    const who = r.approver_id === userId ? 'you, as ' + roleLabels[r.approver_role] : `${r.approver_name} (${roleLabels[r.approver_role]})`;
    return 'First-level approval: ' + who;
  }
  if (r.status === 'PENDING_GM') return 'General Manager approval';
  if (r.status === 'PENDING_FINANCE') return 'Finance review';
  if (r.status === 'PENDING_RELEASE') return 'Admin to release the budget';
  if (r.status === 'RETURNED') return 'Returned to you: edit and resubmit';
  if (r.status === 'RELEASED') return 'Liquidation: ' + (liquidatorOf(r) === userId ? 'you submit the amount spent and receipts' : (r.liquidator_name || r.requester_name || 'the liquidator') + ' submits the amount spent and receipts');
  if (r.status === 'PENDING_LIQ_REVIEW') return 'Finance to confirm the liquidation';
  if (r.status === 'PENDING_TOPUP') return 'Admin to reimburse the difference';
  if (r.status === 'PENDING_RECEIPT') return 'Requester to confirm receiving the additional amount';
  if (r.status === 'PENDING_RETURN') return 'Requester to return the unspent balance to Finance';
  if (r.status === 'PENDING_CONFIRM') return 'Finance to confirm the returned balance';
  if (r.status === 'LIQUIDATED') return 'Liquidated by Finance';
  return 'Budget released';
}

// Group rule: a person only works inside their own AG group. A request with no group (made before groups existed) is open to every group.
const inGroup = (user, ag) => ag == null || user.ag === ag;

// What the signed-in user may do with a request right now.
function actionsFor(user, r) {
  // Project Supervisor / Base Leader requests: the Account Executive they picked reviews them first.
  if (r.status === 'PENDING_AE' && user.role === 'AE' && r.ae_reviewer_id === user.id) return ['approve', 'return'];
  // An Account Manager can never approve their own request; a General Manager can.
  if (r.status === 'PENDING_APPROVAL' && APPROVER_ROLES.includes(user.role) && r.approver_id === user.id
    && (r.requester_id !== user.id || user.role === 'GM')) return ['approve', 'return'];
  if (r.status === 'PENDING_GM' && user.role === 'GM' && inGroup(user, r.requester_ag)) return ['approve', 'return'];      // second approval: a General Manager of the same AG group
  if (r.status === 'PENDING_FINANCE' && user.role === 'FIN') return ['approve', 'return'];
  if (r.status === 'PENDING_RELEASE' && user.role === 'ADMIN') return ['release'];
  if (r.status === 'RELEASED' && liquidatorOf(r) === user.id) return ['submitliq'];   // the assigned liquidator submits the amount spent and receipts
  if (r.status === 'PENDING_LIQ_REVIEW' && user.role === 'FIN') return ['liquidate', 'sendback'];  // Finance confirms (or sends it back to the liquidator)
  if (r.status === 'PENDING_TOPUP' && user.role === 'ADMIN') return ['topup'];                         // overspent: Admin reimburses the difference
  if (r.status === 'PENDING_RECEIPT' && r.requester_id === user.id) return ['receive'];               // ...and the requester confirms receiving it
  if (r.status === 'PENDING_RETURN' && r.requester_id === user.id) return ['giveback'];               // unspent: the requester returns it to Finance
  if (r.status === 'PENDING_CONFIRM' && user.role === 'FIN') return ['confirm'];                       // ...and Finance confirms receiving it
  return [];
}

// Something the person has to do: approve / return / release / liquidate, or (for the requester) edit a returned request.
const needsMyAction = (user, r) => actionsFor(user, r).length > 0 || (r.status === 'RETURNED' && r.requester_id === user.id);

const todoText = (status) => ({
  PENDING_AE: 'Waiting for your review (Account Executive)',
  PENDING_APPROVAL: 'Waiting for your approval',
  PENDING_GM: 'Waiting for your General Manager approval',
  PENDING_FINANCE: 'Waiting for your Finance review',
  PENDING_RELEASE: 'Ready for you to release the budget',
  RELEASED: 'Submit the liquidation: amount spent and receipts',
  PENDING_LIQ_REVIEW: 'Confirm the submitted liquidation',
  PENDING_TOPUP: 'Reimburse the difference to the requester',
  PENDING_RECEIPT: 'Confirm you received the additional amount',
  PENDING_RETURN: 'Return the unspent balance to Finance, then confirm',
  PENDING_CONFIRM: 'Confirm the returned balance was received',
  RETURNED: 'Returned to you: edit and resubmit',
}[status] || 'Needs your action');

const canView = (user, r) => SEES_ALL.includes(user.role) || r.requester_id === user.id || r.approver_id === user.id
  || (r.ae_reviewer_id != null && r.ae_reviewer_id === user.id) || (r.liquidator_id != null && r.liquidator_id === user.id);

function dashboardStats(rows) {
  const done = rows.filter((r) => DONE.includes(r.status));
  const cents = done.reduce((a, r) => a + Math.round(Number(r.total) * 100), 0);
  return {
    needs: rows.filter((r) => r.actions.length).length,
    inProgress: rows.filter((r) => OPEN.includes(r.status)).length,
    released: done.length,
    releasedTotal: cents / 100,
  };
}

module.exports = {
  AE_LIKE_ROLES, AE_REVIEW_ROLES, LIQUIDATOR_ROLES, LIMIT_CENTS, GM_ONLY_FROM_LIMIT, UNLIQUIDATED, needsGm, overLimit, cents, firstStatus, routeText, outstandingCents, liquidatorOf,
  AG_GROUPS, DONE, SETTLING, OPEN, settleStatus, AE_CARDS, STAFF_CARDS, cardRows, normalizeJo, makeRef,
  TYPES, CATEGORIES, STATUS, MAX_ITEMS, MAX_ATTACHMENTS, REQUESTER_ROLES, APPROVER_ROLES, PHOTO_NAME_RE, FILE_NAME_RE, PENDING, STAGES, SEES_ALL, afterFirstLevel,
  fmtSize, stageCounts, whereIs,
  refNo, statusClass, money, fmtDate, toDecimal, toCents, blankRow, parseRequestForm, actionsFor, inGroup, needsMyAction, todoText, canView, dashboardStats,
};
