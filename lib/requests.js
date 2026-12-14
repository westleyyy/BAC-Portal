// Request workflow rules. Pure functions (no database), so they can be unit-tested.
const TYPES = ['Budget Request', 'Payment Request'];
const CATEGORIES = [
  'Allowances & Miscellaneous', 'Manpower', 'Materials & Supplies', 'Vehicle Hire',
  'Venue Fee', 'Travel & Accommodations', 'Freight & Warehousing', 'Equipments',
];
const STATUS = {
  PENDING_APPROVAL: 'Pending approval',
  PENDING_GM: 'Pending GM approval',
  PENDING_FINANCE: 'Pending Finance',
  PENDING_RELEASE: 'Pending release',
  RELEASED: 'Released',
  LIQUIDATED: 'Liquidated',
  PENDING_TOPUP: 'Pending additional release',
  PENDING_RECEIPT: 'Pending receipt',
  PENDING_RETURN: 'Pending balance return',
  PENDING_CONFIRM: 'Pending Finance confirmation',
  RETURNED: 'Returned',
};
const AG_GROUPS = [3, 4, 5, 6];
// After Finance liquidates, a balance may still have to be settled:
//   balance = released budget - liquidated amount
//   zero      -> done (Liquidated)
//   negative  -> overspent: Finance -> Admin releases the extra -> Requester confirms receipt -> Liquidated
//   positive  -> unspent:   Finance -> Requester returns it     -> Finance confirms receipt  -> Liquidated
const SETTLING = ['PENDING_TOPUP', 'PENDING_RECEIPT', 'PENDING_RETURN', 'PENDING_CONFIRM'];
const DONE = ['RELEASED', 'LIQUIDATED'].concat(SETTLING);          // budget released (liquidated and settling ones still count as released)
const MAX_ITEMS = 20;
const REQUESTER_ROLES = ['AE', 'AM', 'GM'];
const APPROVER_ROLES = ['AM', 'GM'];
const MAX_ATTACHMENTS = 5;
const PHOTO_NAME_RE = /^[a-f0-9]{32}\.(jpg|png|webp)$/;
const FILE_NAME_RE = /^[a-f0-9]{32}\.(jpg|png|webp|pdf)$/;     // photos and attachments
const PENDING = ['PENDING_APPROVAL', 'PENDING_GM', 'PENDING_FINANCE', 'PENDING_RELEASE'];
const OPEN = PENDING.concat(SETTLING);          // not finished yet
const SEES_ALL = ['FIN', 'ADMIN', 'GM'];       // these roles can open every request
const settleStatus = (balanceCents) => (balanceCents === 0 ? 'LIQUIDATED' : balanceCents < 0 ? 'PENDING_TOPUP' : 'PENDING_RETURN');
const STAGES = [
  { key: 'PENDING_APPROVAL', label: 'Waiting for first-level approval (Account Manager or General Manager)' },
  { key: 'PENDING_GM', label: 'Waiting for General Manager approval (when the first approver is an Account Manager)' },
  { key: 'PENDING_FINANCE', label: 'Waiting for Finance review' },
  { key: 'PENDING_RELEASE', label: 'Waiting for Admin to release the budget' },
];

// Where a request goes after the first-level approver approves it:
// an Account Manager's approval must also go through a General Manager; a General Manager's goes straight to Finance.
const afterFirstLevel = (approverRole) => (approverRole === 'AM' ? 'PENDING_GM' : 'PENDING_FINANCE');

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
  return { errors, type, projectId, approverId, purpose, rows, items, totalCents };
}

const fmtSize = (n) => (n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB');

// How many requests are at each pending stage.
const stageCounts = (rows) => STAGES.map((s) => ({ ...s, count: rows.filter((r) => r.status === s.key).length }));

// Account Executive counters: Pending request (total), AM/GM, Finance, Admin.
const AE_CARDS = [
  { key: 'pending', label: 'Pending request', statuses: OPEN },
  { key: 'amgm', label: 'AM/GM', statuses: ['PENDING_APPROVAL', 'PENDING_GM'] },
  { key: 'finance', label: 'Finance', statuses: ['PENDING_FINANCE', 'PENDING_CONFIRM'] },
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
  if (r.status === 'PENDING_APPROVAL') {
    const who = r.approver_id === userId ? 'you, as ' + roleLabels[r.approver_role] : `${r.approver_name} (${roleLabels[r.approver_role]})`;
    return 'First-level approval: ' + who;
  }
  if (r.status === 'PENDING_GM') return 'General Manager approval';
  if (r.status === 'PENDING_FINANCE') return 'Finance review';
  if (r.status === 'PENDING_RELEASE') return 'Admin to release the budget';
  if (r.status === 'RETURNED') return 'Returned to you: edit and resubmit';
  if (r.status === 'PENDING_TOPUP') return 'Admin to release the additional amount';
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
  // An Account Manager can never approve their own request; a General Manager can.
  if (r.status === 'PENDING_APPROVAL' && APPROVER_ROLES.includes(user.role) && r.approver_id === user.id
    && (r.requester_id !== user.id || user.role === 'GM')) return ['approve', 'return'];
  if (r.status === 'PENDING_GM' && user.role === 'GM' && inGroup(user, r.requester_ag)) return ['approve', 'return'];      // second approval: a General Manager of the same AG group
  if (r.status === 'PENDING_FINANCE' && user.role === 'FIN') return ['approve', 'return'];
  if (r.status === 'PENDING_RELEASE' && user.role === 'ADMIN') return ['release'];
  if (r.status === 'RELEASED' && user.role === 'FIN') return ['liquidate'];      // only after the Admin released the budget
  if (r.status === 'PENDING_TOPUP' && user.role === 'ADMIN') return ['topup'];                         // overspent: Admin releases the extra amount
  if (r.status === 'PENDING_RECEIPT' && r.requester_id === user.id) return ['receive'];               // ...and the requester confirms receiving it
  if (r.status === 'PENDING_RETURN' && r.requester_id === user.id) return ['giveback'];               // unspent: the requester returns it to Finance
  if (r.status === 'PENDING_CONFIRM' && user.role === 'FIN') return ['confirm'];                       // ...and Finance confirms receiving it
  return [];
}

// Something the person has to do: approve / return / release / liquidate, or (for the requester) edit a returned request.
const needsMyAction = (user, r) => actionsFor(user, r).length > 0 || (r.status === 'RETURNED' && r.requester_id === user.id);

const todoText = (status) => ({
  PENDING_APPROVAL: 'Waiting for your approval',
  PENDING_GM: 'Waiting for your General Manager approval',
  PENDING_FINANCE: 'Waiting for your Finance review',
  PENDING_RELEASE: 'Ready for you to release the budget',
  RELEASED: 'Budget released: ready to liquidate',
  PENDING_TOPUP: 'Release the additional amount to the requester',
  PENDING_RECEIPT: 'Confirm you received the additional amount',
  PENDING_RETURN: 'Return the unspent balance to Finance, then confirm',
  PENDING_CONFIRM: 'Confirm the returned balance was received',
  RETURNED: 'Returned to you: edit and resubmit',
}[status] || 'Needs your action');

const canView = (user, r) => SEES_ALL.includes(user.role) || r.requester_id === user.id || r.approver_id === user.id;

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
  AG_GROUPS, DONE, SETTLING, OPEN, settleStatus, AE_CARDS, STAFF_CARDS, cardRows, normalizeJo, makeRef,
  TYPES, CATEGORIES, STATUS, MAX_ITEMS, MAX_ATTACHMENTS, REQUESTER_ROLES, APPROVER_ROLES, PHOTO_NAME_RE, FILE_NAME_RE, PENDING, STAGES, SEES_ALL, afterFirstLevel,
  fmtSize, stageCounts, whereIs,
  refNo, statusClass, money, fmtDate, toDecimal, toCents, blankRow, parseRequestForm, actionsFor, inGroup, needsMyAction, todoText, canView, dashboardStats,
};
