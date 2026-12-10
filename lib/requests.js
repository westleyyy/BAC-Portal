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
  RETURNED: 'Returned',
};
const MAX_ITEMS = 20;
const REQUESTER_ROLES = ['AE', 'AM', 'GM'];
const APPROVER_ROLES = ['AM', 'GM'];
const MAX_ATTACHMENTS = 5;
const PHOTO_NAME_RE = /^[a-f0-9]{32}\.(jpg|png|webp)$/;
const FILE_NAME_RE = /^[a-f0-9]{32}\.(jpg|png|webp|pdf)$/;     // photos and attachments
const PENDING = ['PENDING_APPROVAL', 'PENDING_GM', 'PENDING_FINANCE', 'PENDING_RELEASE'];
const SEES_ALL = ['FIN', 'ADMIN', 'GM'];       // these roles can open every request
const STAGES = [
  { key: 'PENDING_APPROVAL', label: 'Waiting for first-level approval (Account Manager or General Manager)' },
  { key: 'PENDING_GM', label: 'Waiting for General Manager approval (when the first approver is an Account Manager)' },
  { key: 'PENDING_FINANCE', label: 'Waiting for Finance review' },
  { key: 'PENDING_RELEASE', label: 'Waiting for Admin to release the budget' },
];

// Where a request goes after the first-level approver approves it:
// an Account Manager's approval must also go through a General Manager; a General Manager's goes straight to Finance.
const afterFirstLevel = (approverRole) => (approverRole === 'AM' ? 'PENDING_GM' : 'PENDING_FINANCE');

const refNo = (id) => 'BR-' + String(id).padStart(3, '0');
const statusClass = (s) => (s === 'RELEASED' ? 'ok' : s === 'RETURNED' ? 'no' : s === 'PENDING_APPROVAL' ? '' : 'hot');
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
const blankRow = () => ({ category: '', particular: '', qty: '', unit_cost: '', acc_no: '', acc_name: '', designation: '', photo_keep: '' });

function parseRequestForm(body) {
  const errors = [];
  const type = TYPES.includes(body.request_type) ? body.request_type : null;
  if (!type) errors.push('Choose a request type.');

  const jo = str(body.jo_no);
  if (jo.length > 30 || (jo && !/^[A-Za-z0-9 _/.-]+$/.test(jo))) errors.push('JO No. may use letters, numbers, spaces and - _ / . only (30 characters max).');

  const approverId = /^\d{1,10}$/.test(str(body.approver_id)) ? Number(body.approver_id) : null;
  if (!approverId) errors.push('Select a first-level approver.');

  const purpose = str(body.purpose).replace(/\r\n/g, '\n');
  if (!purpose) errors.push('Add a purpose or justification.');
  else if (purpose.length > 1000) errors.push('Purpose is too long (1000 characters max).');

  const cols = {};
  ['category', 'particular', 'qty', 'unit_cost', 'acc_no', 'acc_name', 'designation', 'photo_keep'].forEach((k) => { cols[k] = asArray(body[k]); });
  const n = cols.category.length;
  if (n < 1 || n > MAX_ITEMS) errors.push(`Add between 1 and ${MAX_ITEMS} expense items.`);

  const rows = [], items = [];
  let totalCents = 0;
  for (let i = 0; i < Math.min(n, MAX_ITEMS); i++) {
    const row = {};
    Object.keys(cols).forEach((k) => { row[k] = str(cols[k][i]); });
    if (!PHOTO_NAME_RE.test(row.photo_keep)) row.photo_keep = '';
    rows.push(row);

    const tag = `Item ${i + 1}: `;
    const before = errors.length;
    if (!CATEGORIES.includes(row.category)) errors.push(tag + 'choose a category.');
    if (!row.particular || row.particular.length > 200) errors.push(tag + 'describe the expense (200 characters max).');
    if (!/^\d{1,6}$/.test(row.qty) || Number(row.qty) < 1) errors.push(tag + 'quantity must be a whole number of at least 1.');
    const unit = toCents(row.unit_cost);
    if (!unit) errors.push(tag + 'enter a unit cost greater than zero.');
    if (row.acc_no.length > 40) errors.push(tag + 'account number is too long.');
    if (row.acc_name.length > 80) errors.push(tag + 'account name is too long.');
    if (row.designation.length > 80) errors.push(tag + 'designation is too long.');
    if (errors.length === before) {
      const line = Number(row.qty) * unit;
      if (line > 99999999999) { errors.push(tag + 'amount is too large.'); continue; }
      totalCents += line;
      items.push({ category: row.category, particular: row.particular, quantity: Number(row.qty), unitCents: unit, lineCents: line, accNo: row.acc_no, accName: row.acc_name, designation: row.designation });
    }
  }
  return { errors, type, jo, approverId, purpose, rows, items, totalCents };
}

const fmtSize = (n) => (n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB');

// How many requests are at each pending stage.
const stageCounts = (rows) => STAGES.map((s) => ({ ...s, count: rows.filter((r) => r.status === s.key).length }));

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
  return 'Budget released';
}

// What the signed-in user may do with a request right now.
function actionsFor(user, r) {
  // An Account Manager can never approve their own request; a General Manager can.
  if (r.status === 'PENDING_APPROVAL' && APPROVER_ROLES.includes(user.role) && r.approver_id === user.id
    && (r.requester_id !== user.id || user.role === 'GM')) return ['approve', 'return'];
  if (r.status === 'PENDING_GM' && user.role === 'GM') return ['approve', 'return'];
  if (r.status === 'PENDING_FINANCE' && user.role === 'FIN') return ['approve', 'return'];
  if (r.status === 'PENDING_RELEASE' && user.role === 'ADMIN') return ['release'];
  return [];
}

const canView = (user, r) => SEES_ALL.includes(user.role) || r.requester_id === user.id || r.approver_id === user.id;

function dashboardStats(rows) {
  const done = rows.filter((r) => r.status === 'RELEASED');
  const cents = done.reduce((a, r) => a + Math.round(Number(r.total) * 100), 0);
  return {
    needs: rows.filter((r) => r.actions.length).length,
    inProgress: rows.filter((r) => r.status !== 'RELEASED' && r.status !== 'RETURNED').length,
    released: done.length,
    releasedTotal: cents / 100,
  };
}

module.exports = {
  TYPES, CATEGORIES, STATUS, MAX_ITEMS, MAX_ATTACHMENTS, REQUESTER_ROLES, APPROVER_ROLES, PHOTO_NAME_RE, FILE_NAME_RE, PENDING, STAGES, SEES_ALL, afterFirstLevel,
  fmtSize, stageCounts, whereIs,
  refNo, statusClass, money, fmtDate, toDecimal, toCents, blankRow, parseRequestForm, actionsFor, canView, dashboardStats,
};
