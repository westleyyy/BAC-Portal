// Request workflow rules. Pure functions (no database), so they can be unit-tested.
const TYPES = ['Budget Request', 'Payment Request'];
const CATEGORIES = [
  'Allowances & Miscellaneous', 'Manpower', 'Materials & Supplies', 'Vehicle Hire',
  'Venue Fee', 'Travel & Accommodations', 'Freight & Warehousing', 'Equipments',
];
const STATUS = {
  PENDING_APPROVAL: 'Pending AM approval',
  PENDING_GM: 'Pending GM approval',
  PENDING_FINANCE: 'Pending Finance',
  PENDING_RELEASE: 'Pending release',
  RELEASED: 'Released: For Liquidation',
  PENDING_AMOUNT_REVIEW: 'Amount for AM/GM review',
  PENDING_LIQ_REVIEW: 'Amount for Finance confirmation',
  PENDING_TOPUP: 'Pending reimbursement',
  PENDING_RECEIPT: 'Reimbursement to confirm',
  PENDING_RETURN: 'Unspent money to return',
  PENDING_CONFIRM: 'Returned money to confirm (Admin)',
  LIQUIDATED: 'Liquidated',
  CLOSED: 'Closed',
  RETURNED: 'Returned',
};
const AG_GROUPS = [3, 4, 5, 6];
// Liquidation, done by the requester after the budget is released:
//   RELEASED -> requester submits the amount spent and the liquidation topsheet
//   -> PENDING_AMOUNT_REVIEW: the request's AM (a GM for an AM requester) checks it, may edit the amount, and approves
//      (a GM requester skips this step)
//   -> PENDING_LIQ_REVIEW: Finance confirms the amount; it is compared with the released budget:
//        equal -> Liquidated
//        over  -> Admin releases the reimbursement -> requester confirms receiving it -> Liquidated
//        under -> requester returns the unspent money to the Admin -> Admin confirms receiving it -> Liquidated
// A released request with no amount submitted within 30 days is Closed (lib/aging.js).
const SETTLING = ['PENDING_TOPUP', 'PENDING_RECEIPT', 'PENDING_RETURN', 'PENDING_CONFIRM'];
const AMOUNT_STEPS = ['PENDING_AMOUNT_REVIEW', 'PENDING_LIQ_REVIEW'];
// Released but not liquidated yet (counts toward the ₱50,000 limit): no amount yet, or the amount is still being reviewed.
const UNLIQUIDATED = ['RELEASED'].concat(AMOUNT_STEPS);
// Budget released. Liquidated, settling and closed ones still count as released.
const DONE = UNLIQUIDATED.concat(['LIQUIDATED'], SETTLING, ['CLOSED']);
const MAX_ITEMS = 20;
// Logistics, Purchasing, Project Supervisor and Base Leader work exactly like an Account Executive.
const AE_LIKE_ROLES = ['AE', 'LOG', 'PUR', 'PS', 'BL'];
const REQUESTER_ROLES = AE_LIKE_ROLES.concat(['AM', 'GM']);
const APPROVER_ROLES = ['AM', 'GM'];
// ₱50,000 rule (in centavos): an AE-type requester whose released-but-not-liquidated budgets add up to ₱50,000 or more cannot create a new request.
const LIMIT_CENTS = 5000000;
const overLimit = (outstandingCents) => outstandingCents >= LIMIT_CENTS;
const cents = (amount) => Math.round(Number(amount || 0) * 100);
// Aging: a released request with no amount submitted gets a warning on day WARN_DAY and is Closed on day AGING_DAYS.
const AGING_DAYS = 30;
const WARN_DAY = 15;
const MAX_ATTACHMENTS = 5;
const PHOTO_NAME_RE = /^[a-f0-9]{32}\.(jpg|png|webp)$/;
const FILE_NAME_RE = /^[a-f0-9]{32}\.(jpg|png|webp|pdf|xlsx|xls)$/;     // photos and attachments (attachments may be Excel)
const PENDING = ['PENDING_APPROVAL', 'PENDING_GM', 'PENDING_FINANCE', 'PENDING_RELEASE'];
const OPEN = PENDING.concat(AMOUNT_STEPS, SETTLING);          // not finished yet (a Released request waits for its requester)
const SEES_ALL = ['FIN', 'ADMIN', 'GM', 'WEBADMIN'];       // these roles can open every request (the Web Admin to manage them)
const settleStatus = (balanceCents) => (balanceCents === 0 ? 'LIQUIDATED' : balanceCents < 0 ? 'PENDING_TOPUP' : 'PENDING_RETURN');
const STAGES = [
  { key: 'PENDING_APPROVAL', label: 'Waiting for Account Manager approval' },
  { key: 'PENDING_GM', label: 'Waiting for General Manager approval' },
  { key: 'PENDING_FINANCE', label: 'Waiting for Finance review' },
  { key: 'PENDING_RELEASE', label: 'Waiting for Admin to release the budget' },
];

// Approval route. A normal requester picks an Account Manager or General Manager of their own AG: AM -> GM -> Finance -> Admin, or GM -> Finance -> Admin.
// An Account Manager's request goes to a General Manager of the same AG first; a General Manager's goes straight to Finance.
// (Older requests may have a General Manager as first-level approver: that goes straight to Finance.)
const afterFirstLevel = (approverRole) => (approverRole === 'AM' ? 'PENDING_GM' : 'PENDING_FINANCE');
const firstStatus = (requesterRole) => (requesterRole === 'GM' ? 'PENDING_FINANCE' : requesterRole === 'AM' ? 'PENDING_GM' : 'PENDING_APPROVAL');
// True when the request has a first-level approver other than the requester (AE-type requests, and older AM requests).
const hasFirstLevel = (r) => r.approver_id != null && r.approver_id !== r.requester_id;
// The approval route in words, for the details page.
function routeText(r) {
  const steps = [];
  if (r.ae_reviewer_id) steps.push('Account Executive');
  if (hasFirstLevel(r)) {
    steps.push(r.approver_role === 'AM' ? 'Account Manager' : 'General Manager');
    if (r.approver_role === 'AM') steps.push('General Manager');
  } else if (r.requester_role !== 'GM') steps.push('General Manager');
  return steps.concat(['Finance', 'Admin']).join(', ');
}
// Who approves the amount spent: 'finance' (a GM requester: Finance confirms directly), 'approver' (the request's
// first-level approver, normally the AM) or 'gm' (an AM requester: any General Manager of the requester's AG).
function amountRoute(r) {
  if (r.requester_role === 'GM') return 'finance';
  return hasFirstLevel(r) ? 'approver' : 'gm';
}
const afterAmountSubmit = (r) => (amountRoute(r) === 'finance' ? 'PENDING_LIQ_REVIEW' : 'PENDING_AMOUNT_REVIEW');
// Total released but not liquidated for a list of a person's requests.
const outstandingCents = (rows, userId) => rows
  .filter((r) => r.requester_id === userId && UNLIQUIDATED.includes(r.status))
  .reduce((a, r) => a + cents(r.total), 0);

// Aging: counts from the later of the release and the activity date. Returns the day numbers, or null when it does not apply.
const DAY_MS = 24 * 60 * 60 * 1000;
function agingOf(r, now = Date.now()) {
  if (r.status !== 'RELEASED' || r.liq_submitted_at || !r.aging_from) return null;
  const from = new Date(r.aging_from).getTime();
  const closesAt = from + AGING_DAYS * DAY_MS;
  return { day: Math.max(0, Math.floor((now - from) / DAY_MS)) + 1, daysLeft: Math.max(0, Math.ceil((closesAt - now) / DAY_MS)), closesAt: new Date(closesAt), warned: now >= from + WARN_DAY * DAY_MS };
}
// Liquidation days: calendar days (Philippine dates) from the request date to the day Finance confirmed the amount spent.
// Request Dec 10, liquidated Dec 15 = 5 days.
const manilaDay = (d) => new Date(d).toLocaleDateString('en-CA', { timeZone: 'Asia/Manila' });     // YYYY-MM-DD
const liquidationDays = (requestedAt, liquidatedAt) => Math.round((Date.parse(manilaDay(liquidatedAt)) - Date.parse(manilaDay(requestedAt))) / 86400000);
const average = (nums) => (nums.length ? Math.round((nums.reduce((a, n) => a + n, 0) / nums.length) * 10) / 10 : null);

// Budget Balance of a JO: Total Budget Amount - what each request uses. A request uses its released amount from the moment the
// budget is released; once its amount spent is approved (by the AM, the GM for an AM requester, Finance for a GM requester) it uses
// that amount instead, so an under-spend adds back and an over-spend takes more. null when no total is set.
const budgetUsed = (r) => (r.liq_approved_amount != null ? cents(r.liq_approved_amount) : DONE.includes(r.status) ? cents(r.total) : 0) / 100;
const budgetBalance = (totalBudget, used) => (totalBudget == null ? null : (cents(totalBudget) - cents(used)) / 100);

// A JO No. is numbers, optionally joined by hyphens: "3000" or "2026-3001" (30 characters max). A leading "JB" is dropped
// ("JB 3000" and "jb3000" both become "3000"). Returns null for anything else.
function normalizeJo(v) {
  const m = /^(?:J[BV][\s-]*)?(\d+(?:-\d+)*)$/i.exec(String(v == null ? '' : v).trim());
  return m && m[1].length <= 30 ? m[1] : null;
}
// The reference number keeps the JB prefix: JO No. 3000 -> JB 3000-01, JB 3000-02 ...
// JV No.: the last two digits of the year plus a running number for that year: JV260001, JV260002, ...
const makeRef = (year, seq) => `JV${String(year).slice(-2)}${String(seq).padStart(4, '0')}`;
const refYear = (d = new Date()) => manilaDay(d).slice(0, 4);          // Philippine-time year
// Reference shown to people: JB 3000-01. Requests made before JO numbers existed keep their old BR-001 style number.
const refNo = (r) => (r && typeof r === 'object' ? (r.ref_no || 'JV-' + String(r.id).padStart(3, '0')) : 'JV-' + String(r).padStart(3, '0'));
// Chip colour of each status: green when done or released, grey when returned or closed, purple for the approval steps,
// pink for the liquidation steps.
const statusClass = (s) => (s === 'LIQUIDATED' ? 'ok' : s === 'RELEASED' ? 'ok release' : s === 'RETURNED' ? 'no' : s === 'CLOSED' ? 'no closed'
  : PENDING.includes(s) ? '' : 'hot');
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
const blankRow = () => ({ category: '', particular: '', qty: '', unit_cost: '', acc_no: '', acc_name: '', designation: '' });

// Activity date: required, YYYY-MM-DD, any real date (past dates included).
function parseDate(v) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(str(v));
  if (!m) return null;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  if (d.getUTCFullYear() < 2000 || d.getUTCFullYear() > 2100 || d.getUTCMonth() !== Number(m[2]) - 1 || d.getUTCDate() !== Number(m[3])) return null;
  return `${m[1]}-${m[2]}-${m[3]}`;
}

// needsApprover: false for an Account Manager or General Manager requester (they pick no first-level approver).
function parseRequestForm(body, { needsApprover = true } = {}) {
  const errors = [];
  const type = TYPES.includes(body.request_type) ? body.request_type : null;
  if (!type) errors.push('Choose a request type.');

  const projectId = /^\d{1,10}$/.test(str(body.project_id)) ? Number(body.project_id) : null;
  if (!projectId) errors.push('Choose a JO No.');

  const approverId = needsApprover && /^\d{1,10}$/.test(str(body.approver_id)) ? Number(body.approver_id) : null;
  if (needsApprover && !approverId) errors.push('Select a first-level approver.');
  const activityDate = parseDate(body.activity_date);
  if (!activityDate) errors.push('Enter the activity date.');

  const purpose = str(body.purpose).replace(/\r\n/g, '\n');
  if (!purpose) errors.push('Add a purpose or justification.');
  else if (purpose.length > 1000) errors.push('Purpose is too long (1000 characters max).');

  const cols = {};
  ['category', 'particular', 'qty', 'unit_cost', 'acc_no', 'acc_name', 'designation'].forEach((k) => { cols[k] = asArray(body[k]); });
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
    if (row.acc_no.length > 40) errors.push(tag + 'account no. is too long (40 characters max).');
    if (row.acc_name.length > 80) errors.push(tag + 'account name is too long.');
    if (row.designation.length > 80) errors.push(tag + 'designation is too long.');
    if (errors.length === before) {
      const line = Number(row.qty) * unit;
      if (line > 99999999999) { errors.push(tag + 'amount is too large.'); continue; }
      totalCents += line;
      items.push({ category: row.category, particular: row.particular, quantity: Number(row.qty), unitCents: unit, lineCents: line, accNo: row.acc_no, accName: row.acc_name, designation: row.designation });
    }
  }
  return { errors, type, projectId, approverId, activityDate, purpose, rows, items, totalCents };
}

const fmtSize = (n) => (n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB');

// How many requests are at each pending stage.
const stageCounts = (rows) => STAGES.map((s) => ({ ...s, count: rows.filter((r) => r.status === s.key).length }));

// Account Executive counters: Pending request (total), AM/GM, Finance, Admin, and the steps waiting for the requester.
const AE_CARDS = [
  { key: 'pending', label: 'Pending request', statuses: OPEN.concat(['RELEASED']) },
  { key: 'amgm', label: 'AM/GM', statuses: ['PENDING_APPROVAL', 'PENDING_GM', 'PENDING_AMOUNT_REVIEW'] },
  { key: 'finance', label: 'Finance', statuses: ['PENDING_FINANCE', 'PENDING_LIQ_REVIEW'] },
  { key: 'admin', label: 'Admin', statuses: ['PENDING_RELEASE', 'PENDING_TOPUP', 'PENDING_CONFIRM'] },
  { key: 'you', label: 'Waiting for you', statuses: ['RELEASED', 'PENDING_RECEIPT', 'PENDING_RETURN', 'RETURNED'] },
];
// Cards for Account Manager, General Manager, Finance and Admin. Each opens a list of the matching requests.
const STAFF_CARDS = [
  { key: 'needs', label: 'Needs your action', test: (r) => r.actions.length > 0 },
  { key: 'progress', label: 'In progress', test: (r) => OPEN.includes(r.status) || r.status === 'RELEASED' },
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
  if (r.status === 'RELEASED') {
    const a = agingOf(r);
    const who = r.requester_id === userId ? 'You submit the amount spent' : `${r.requester_name || 'The requester'} submits the amount spent`;
    return a ? `${who} (closes in ${a.daysLeft} day${a.daysLeft === 1 ? '' : 's'})` : who;
  }
  if (r.status === 'PENDING_AMOUNT_REVIEW') {
    if (amountRoute(r) === 'gm') return 'General Manager to approve the amount spent';
    return 'Amount review: ' + (r.approver_id === userId ? 'you' : `${r.approver_name} (${roleLabels[r.approver_role]})`);
  }
  if (r.status === 'PENDING_LIQ_REVIEW') return 'Finance to confirm the amount spent';
  if (r.status === 'PENDING_TOPUP') return 'Admin to release the reimbursement';
  if (r.status === 'PENDING_RECEIPT') return 'Requester to confirm receiving the reimbursement';
  if (r.status === 'PENDING_RETURN') return 'Requester to return the unspent money to the Admin';
  if (r.status === 'PENDING_CONFIRM') return 'Admin to confirm receiving the returned money';
  if (r.status === 'LIQUIDATED') return 'Liquidated';
  if (r.status === 'CLOSED') return 'Closed: no amount was submitted within 30 days';
  return 'Budget released';
}

// Group rule: a person only works inside their own AG group. A request with no group (made before groups existed) is open to every group.
const inGroup = (user, ag) => ag == null || user.ag === ag;

// The person who approves the amount spent (PENDING_AMOUNT_REVIEW).
function isAmountReviewer(user, r) {
  const route = amountRoute(r);
  if (route === 'approver') return APPROVER_ROLES.includes(user.role) && r.approver_id === user.id;
  if (route === 'gm') return user.role === 'GM' && user.id !== r.requester_id && inGroup(user, r.requester_ag);
  return false;
}

// What the signed-in user may do with a request right now.
function actionsFor(user, r) {
  // An Account Manager can never approve their own request (older requests: a General Manager could).
  if (r.status === 'PENDING_APPROVAL' && APPROVER_ROLES.includes(user.role) && r.approver_id === user.id
    && (r.requester_id !== user.id || user.role === 'GM')) return ['approve', 'return'];
  // General Manager approval: after an Account Manager, or the first step of an Account Manager's own request. Same AG group.
  if (r.status === 'PENDING_GM' && user.role === 'GM' && user.id !== r.requester_id && inGroup(user, r.requester_ag)) return ['approve', 'return'];
  if (r.status === 'PENDING_FINANCE' && user.role === 'FIN') return ['approve', 'return'];
  if (r.status === 'PENDING_RELEASE' && user.role === 'ADMIN') return ['release'];
  if (r.status === 'RELEASED' && r.requester_id === user.id) return ['submitliq'];                       // the requester submits the amount spent
  if (r.status === 'PENDING_AMOUNT_REVIEW' && isAmountReviewer(user, r)) return ['amountok', 'amountback'];   // AM (or GM) checks, may edit, approves
  if (r.status === 'PENDING_LIQ_REVIEW' && user.role === 'FIN') return ['liquidate', 'sendback'];          // Finance confirms (or returns it)
  if (r.status === 'PENDING_TOPUP' && user.role === 'ADMIN') return ['topup'];                             // over: Admin releases the reimbursement
  if (r.status === 'PENDING_RECEIPT' && r.requester_id === user.id) return ['receive'];                   // ...and the requester confirms receiving it
  if (r.status === 'PENDING_RETURN' && r.requester_id === user.id) return ['giveback'];                   // under: the requester returns it to the Admin
  if (r.status === 'PENDING_CONFIRM' && user.role === 'ADMIN') return ['confirm'];                         // ...and the Admin confirms receiving it
  return [];
}

// Something the person has to do: approve / return / release / liquidate, or (for the requester) edit a returned request.
const needsMyAction = (user, r) => actionsFor(user, r).length > 0 || (r.status === 'RETURNED' && r.requester_id === user.id);

const todoText = (status) => ({
  PENDING_APPROVAL: 'Waiting for your approval',
  PENDING_GM: 'Waiting for your General Manager approval',
  PENDING_FINANCE: 'Waiting for your Finance review',
  PENDING_RELEASE: 'Ready for you to release the budget',
  RELEASED: 'Submit the amount spent and the liquidation topsheet',
  PENDING_AMOUNT_REVIEW: 'Check and approve the amount spent',
  PENDING_LIQ_REVIEW: 'Confirm the amount spent',
  PENDING_TOPUP: 'Release the reimbursement to the requester',
  PENDING_RECEIPT: 'Confirm you received the reimbursement',
  PENDING_RETURN: 'Return the unspent money to the Admin, then confirm',
  PENDING_CONFIRM: 'Confirm the returned money was received',
  RETURNED: 'Returned to you: edit and resubmit',
}[status] || 'Needs your action');

const canView = (user, r) => SEES_ALL.includes(user.role) || r.requester_id === user.id || r.approver_id === user.id
  || (r.ae_reviewer_id != null && r.ae_reviewer_id === user.id);

function dashboardStats(rows) {
  const done = rows.filter((r) => DONE.includes(r.status));
  const c = done.reduce((a, r) => a + cents(r.total), 0);
  return {
    needs: rows.filter((r) => r.actions.length).length,
    inProgress: rows.filter((r) => OPEN.includes(r.status) || r.status === 'RELEASED').length,
    released: done.length,
    releasedTotal: c / 100,
  };
}

// Every step this request goes through, in order (its own route: who approves, who checks the amount, how it settles).
function flowSteps(r) {
  const first = hasFirstLevel(r);
  const steps = [];
  if (first) steps.push('PENDING_APPROVAL');
  if (first ? r.approver_role === 'AM' : r.requester_role !== 'GM') steps.push('PENDING_GM');
  steps.push('PENDING_FINANCE', 'PENDING_RELEASE', 'RELEASED');
  if (amountRoute(r) !== 'finance') steps.push('PENDING_AMOUNT_REVIEW');
  steps.push('PENDING_LIQ_REVIEW');
  const bal = r.balance == null ? 0 : Number(r.balance);
  if (bal < 0 || r.status === 'PENDING_TOPUP' || r.status === 'PENDING_RECEIPT') steps.push('PENDING_TOPUP', 'PENDING_RECEIPT');
  else if (bal > 0 || r.status === 'PENDING_RETURN' || r.status === 'PENDING_CONFIRM') steps.push('PENDING_RETURN', 'PENDING_CONFIRM');
  steps.push('LIQUIDATED');
  return steps;
}
// Steps the Web Admin can move a request back to: the ones before where it is now. None for a Returned (with the
// requester) or Closed (read-only) request.
function earlierSteps(r) {
  const steps = flowSteps(r), i = steps.indexOf(r.status);
  return i > 0 ? steps.slice(0, i) : [];
}
// Fields to clear when a request moves back to `to`, so nothing done after that step still counts (budget balance, aging, settlement).
function clearForStep(to) {
  const i = (k) => ['PENDING_APPROVAL', 'PENDING_GM', 'PENDING_FINANCE', 'PENDING_RELEASE', 'RELEASED', 'PENDING_AMOUNT_REVIEW', 'PENDING_LIQ_REVIEW'].indexOf(k);
  const cols = [];
  if (PENDING.includes(to)) cols.push('aging_from = NULL', 'aging_warned = 0', 'liq_submitted_amount = NULL', 'liq_submitted_at = NULL');
  if (i(to) !== -1 && i(to) <= i('PENDING_AMOUNT_REVIEW')) cols.push('liq_approved_amount = NULL', 'liq_approved_at = NULL');
  if (i(to) !== -1) cols.push('liquidated_amount = NULL', 'balance = NULL');
  return cols;
}

// The steps shown on a request's progress bar, and which one it is at (steps.length when finished; -1 when not shown).
function progressOf(r) {
  const at = {
    PENDING_APPROVAL: 'AM', PENDING_GM: 'GM', PENDING_FINANCE: 'Finance', PENDING_RELEASE: 'Release',
    RELEASED: 'Amount', PENDING_AMOUNT_REVIEW: 'Amount review', PENDING_LIQ_REVIEW: 'Finance check',
  }[r.status] || (SETTLING.includes(r.status) ? 'Settlement' : null);
  const first = hasFirstLevel(r);
  const settles = at === 'Settlement' || (r.status === 'LIQUIDATED' && r.balance != null && Number(r.balance) !== 0);
  const steps = ['AM', 'GM', 'Finance', 'Release', 'Amount', 'Amount review', 'Finance check', 'Settlement'].filter((s) => {
    if (s === 'AM') return first || at === s;
    if (s === 'GM') return (first ? r.approver_role === 'AM' : r.requester_role !== 'GM') || at === s;
    if (s === 'Amount review') return amountRoute(r) !== 'finance' || at === s;
    if (s === 'Settlement') return settles;
    return true;
  });
  if (first && r.approver_role === 'GM') steps[0] = 'GM';
  if (r.status === 'LIQUIDATED') return { steps, now: steps.length };
  if (r.status === 'CLOSED') return { steps: steps.slice(0, steps.indexOf('Amount')).concat(['Closed']), now: steps.indexOf('Amount') };
  return { steps, now: at ? steps.indexOf(at === 'AM' && first && r.approver_role === 'GM' ? 'GM' : at) : -1 };
}

module.exports = {
  AE_LIKE_ROLES, LIMIT_CENTS, UNLIQUIDATED, AMOUNT_STEPS, AGING_DAYS, WARN_DAY, overLimit, cents, firstStatus, routeText, outstandingCents,
  liquidationDays, average, amountRoute, afterAmountSubmit, isAmountReviewer, agingOf, budgetBalance, budgetUsed, progressOf, parseDate,
  AG_GROUPS, DONE, SETTLING, OPEN, settleStatus, AE_CARDS, STAFF_CARDS, cardRows, normalizeJo, makeRef, refYear,
  TYPES, CATEGORIES, STATUS, MAX_ITEMS, MAX_ATTACHMENTS, REQUESTER_ROLES, APPROVER_ROLES, PHOTO_NAME_RE, FILE_NAME_RE, PENDING, STAGES, SEES_ALL, afterFirstLevel,
  fmtSize, stageCounts, whereIs, flowSteps, earlierSteps, clearForStep, hasFirstLevel,
  refNo, statusClass, money, fmtDate, toDecimal, toCents, blankRow, parseRequestForm, actionsFor, inGroup, needsMyAction, todoText, canView, dashboardStats, asArray,
};
