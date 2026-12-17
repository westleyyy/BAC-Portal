const express = require('express');
const pool = require('../config/db');
const { ROLES } = require('../lib/roles');
const R = require('../lib/requests');
const up = require('../lib/uploads');
const { sendNotice } = require('../lib/mailer');
const { wrap, requireLogin, requireRole, verifyCsrfBody } = require('../middleware/security');

const router = express.Router();
const asRequester = requireRole(...R.REQUESTER_ROLES);
class Stale extends Error {}            // the request changed while the person was working on it

const LIST_SQL = `SELECT r.id, r.ref_no, r.request_type, r.jo_no, r.project_name, r.requester_id, r.approver_id, r.ae_reviewer_id, r.purpose, r.total, r.status, r.return_remarks,
  r.activity_date, DATE_FORMAT(r.activity_date, '%Y-%m-%d') AS activity_ymd, r.aging_from, r.aging_warned,
  r.liq_submitted_amount, r.liq_submitted_at, r.liq_approved_amount, r.liq_approved_at, r.liquidated_amount, r.balance, r.created_at,
  u.full_name AS requester_name, u.role AS requester_role, u.email AS requester_email, u.ag_no AS requester_ag,
  a.full_name AS approver_name, a.role AS approver_role, a.email AS approver_email,
  ae.full_name AS ae_reviewer_name, ae.email AS ae_reviewer_email,
  (SELECT MAX(h.created_at) FROM request_history h WHERE h.request_id = r.id AND h.action = 'RELEASED') AS released_at,
  (SELECT MAX(h.created_at) FROM request_history h WHERE h.request_id = r.id AND h.action = 'LIQUIDATED') AS liquidated_at
  FROM requests r JOIN users u ON u.id = r.requester_id LEFT JOIN users a ON a.id = r.approver_id
  LEFT JOIN users ae ON ae.id = r.ae_reviewer_id`;
// Requests a person who cannot see everything is part of: as requester, first-level approver, or (older requests) reviewing AE.
const MINE_SQL = '(r.requester_id = ? OR r.approver_id = ? OR r.ae_reviewer_id = ?)';
const mineParams = (u) => [u.id, u.id, u.id];

const idOf = (req) => { const n = Number(req.params.id); return Number.isInteger(n) && n > 0 ? n : null; };
const notFound = (res) => res.status(404).render('error', { title: 'Not found', message: 'That request does not exist or you do not have access to it.' });
const loadRequest = async (id) => (await pool.query(`${LIST_SQL} WHERE r.id = ?`, [id]))[0][0];

async function tx(fn) {
  const c = await pool.getConnection();
  try {
    await c.beginTransaction();
    const out = await fn(c);
    await c.commit();
    return out;
  } catch (e) {
    try { await c.rollback(); } catch (_) { /* ignore */ }
    throw e;
  } finally { c.release(); }
}
// Two people saving under the same JO No. at the same moment can collide on the running number: try again.
async function txRetry(fn) {
  for (let i = 0; ; i++) {
    try { return await tx(fn); } catch (e) {
      if (i < 3 && (e.code === 'ER_DUP_ENTRY' || e.code === 'ER_LOCK_DEADLOCK')) continue;
      throw e;
    }
  }
}
// Next JV No.: the year plus a running number for that year (JV260001, JV260002, ...), across all requests.
// It is locked inside the transaction so two requests made at the same moment never get the same number.
// JV Nos. never change once given. Older requests keep their old JV No. (for example JV 3000-01).
async function nextRef(c) {
  const year = R.refYear();
  const [[last]] = await c.query(
    "SELECT ref_no FROM requests WHERE ref_no REGEXP ? ORDER BY LENGTH(ref_no) DESC, ref_no DESC LIMIT 1 FOR UPDATE", [`^JV${year.slice(-2)}[0-9]{4,}$`]);
  return R.makeRef(year, last ? Number(last.ref_no.slice(4)) + 1 : 1);
}

// ---------- Notices: an in-portal notification (the bell) and an e-mail. Never block or fail the request. ----------
// People of a role; with `ag`, only those of that AG group.
const usersOf = async (role, ag) => (await pool.query(
  "SELECT id, email FROM users WHERE role = ? AND email_verified = 1 AND approved = 1 AND frozen = 0 AND (? IS NULL OR ag_no = ?)", [role, ag == null ? null : ag, ag == null ? null : ag]))[0];
// mode: 'both' = bell update + e-mail, 'mail' = e-mail only, 'app' = bell update only.
// "Needs your action" items are not stored as updates: the bell reads them live, so they leave it the moment the request moves on.
function notify(people, requestId, subject, lines, mode = 'both') {
  const list = [].concat(people).filter((p) => p && p.id);
  const link = process.env.APP_URL ? `\n\nOpen it: ${process.env.APP_URL.replace(/\/$/, '')}/requests/${requestId}` : '\n\nOpen the portal to review it.';
  if (list.length && mode !== 'mail') {
    pool.query('INSERT INTO notifications (user_id, request_id, message) VALUES ?', [list.map((p) => [p.id, requestId, subject.slice(0, 255)])])
      .catch((e) => console.error('Notification failed:', e.code || '', String(e.message).split('\n')[0]));
  }
  if (mode !== 'app') list.filter((p) => p.email).forEach((p) =>
    sendNotice(p.email, subject, lines.join('\n') + link).catch((e) => console.error('Notice failed:', e.code || '', String(e.message).split('\n')[0])));
}

// First-level approver of an AE-type requester (AE, Logistics, Purchasing, Project Supervisor, Base Leader): an Account Manager
// or General Manager of their own AG group. An AM's approval then goes to a GM; a GM's goes straight to Finance.
// Account Managers and General Managers pick no first-level approver (see R.firstStatus).
const needsApprover = (user) => R.AE_LIKE_ROLES.includes(user.role);
const approversFor = async (user) => (!user.ag || !needsApprover(user) ? [] : (await pool.query(
  "SELECT id, full_name, email, role FROM users WHERE role IN ('AM','GM') AND ag_no = ? AND id <> ? AND email_verified = 1 AND approved = 1 AND frozen = 0 ORDER BY role, full_name", [user.ag, user.id]))[0]);
// Released but not liquidated (₱50,000 limit): the sum of this person's own requests waiting for liquidation.
async function outstandingOf(userId) {
  const [[row]] = await pool.query('SELECT COALESCE(SUM(total), 0) AS t FROM requests WHERE requester_id = ? AND status IN (?)', [userId, R.UNLIQUIDATED]);
  return R.cents(row.t);
}
const limitApplies = needsApprover;          // the same roles have an approver and a liquidation limit
const limitMessage = (c) => `You have ${R.money(c / 100)} released but not yet liquidated. Liquidate it to bring it under ${R.money(R.LIMIT_CENTS / 100)} before creating a new request.`;
const receiptsOf = async (id) => (await pool.query(
  'SELECT l.id, l.stored_name, l.original_name, l.size_bytes, l.kind, l.created_at, u.full_name AS uploaded_by_name FROM liquidation_receipts l JOIN users u ON u.id = l.uploaded_by WHERE l.request_id = ? ORDER BY l.id', [id]))[0];
const attachmentsOf = async (id) => (await pool.query('SELECT id, stored_name, original_name, size_bytes FROM request_attachments WHERE request_id = ? ORDER BY id', [id]))[0];

// JO numbers this person may choose: only those of their own AG group (nothing until the Web Admin assigns one).
function projectScope(user) {
  return user.ag ? { where: 'WHERE ag_no = ?', params: [user.ag] } : null;
}
async function projectsFor(user) {
  const s = projectScope(user);
  if (!s) return [];
  return (await pool.query(`SELECT id, jo_no, project_name, ag_no FROM projects ${s.where} ORDER BY jo_no`, s.params))[0];
}
async function findProject(user, id) {
  const s = projectScope(user);
  if (!s || !id) return null;
  return (await pool.query(`SELECT id, jo_no, project_name FROM projects ${s.where ? s.where + ' AND' : 'WHERE'} id = ?`, [...s.params, id]))[0][0] || null;
}

async function renderForm(res, req, status, { mode, action, form, remarks, refLabel, attachments }) {
  res.status(status).render('request-form', {
    mode, action, form, remarks, refLabel, attachments: attachments || [],
    approvers: await approversFor(req.user), projects: await projectsFor(req.user), needsApprover: needsApprover(req.user),
    types: R.TYPES, categories: R.CATEGORIES, maxItems: R.MAX_ITEMS, blankRow: R.blankRow, maxAttachments: R.MAX_ATTACHMENTS,
  });
}
const echo = (p, body) => ({ type: p.type || R.TYPES[0], projectId: p.projectId, approverId: p.approverId, activityDate: p.activityDate || String(body.activity_date || '').slice(0, 10), purpose: p.purpose, rows: p.rows.length ? p.rows : [R.blankRow()] });

// Shared by create and resubmit: validate everything, return what to save or the errors to show.
async function prepare(req, existingAtts) {
  const p = R.parseRequestForm(req.body, { needsApprover: needsApprover(req.user) });
  const files = up.collectAttachments(req);
  const errors = p.errors.slice();
  if (!req.user.ag) errors.push('Your account has no AG No. yet. Ask the Web Admin to assign it.');
  if (files.error) errors.push(files.error);

  const removeIds = new Set(R.asArray(req.body.remove_attachment).map(Number).filter(Number.isInteger));
  const removedAtts = (existingAtts || []).filter((a) => removeIds.has(a.id));
  const keptCount = (existingAtts || []).length - removedAtts.length;
  const total = keptCount + files.attachments.length;
  if (total > R.MAX_ATTACHMENTS) errors.push(`You can attach up to ${R.MAX_ATTACHMENTS} files in total.`);
  if (p.type === 'Payment Request' && total === 0 && !files.error) errors.push('A Payment Request needs at least one attachment.');

  const project = p.projectId ? await findProject(req.user, p.projectId) : null;
  if (p.projectId && !project) errors.push('Choose a JO No. from your group\'s list.');
  // The account no. of every expense item is the JO No.
  if (project) p.items.forEach((it) => { it.accNo = project.jo_no; });

  let approver = null;
  if (p.approverId) {
    approver = (await approversFor(req.user)).find((x) => x.id === p.approverId) || null;
    if (!approver) errors.push('Select a valid Account Manager or General Manager from your own AG group.');
  }
  return { p, errors, project, approver, removedAtts, newAtts: files.attachments, uploaded: files.attachments.map((a) => a.file) };
}

// Who is told about a new or resubmitted request: the Account Manager picked, the General Managers of the AG (Account Manager
// requester) or Finance (General Manager requester).
async function firstReviewers(user, approver) {
  if (approver) return { people: approver, label: approver.full_name };
  if (user.role === 'AM') return { people: await usersOf('GM', user.ag), label: 'the General Managers of AG ' + user.ag };
  return { people: await usersOf('FIN'), label: 'Finance' };
}

const itemValues = (id, items) => items.map((it, i) => [id, i + 1, it.category, it.particular, it.quantity, R.toDecimal(it.unitCents), R.toDecimal(it.lineCents), it.accNo || '', it.accName, it.designation, null]);
const INSERT_ITEMS = 'INSERT INTO request_items (request_id, line_no, category, particular, quantity, unit_cost, line_total, account_no, account_name, designation, photo_file) VALUES ?';
const INSERT_ATTACHMENTS = 'INSERT INTO request_attachments (request_id, stored_name, original_name, size_bytes) VALUES ?';
const addHistory = (c, id, actor, action, remarks) => c.query('INSERT INTO request_history (request_id, actor_id, action, remarks) VALUES (?, ?, ?, ?)', [id, actor, action, remarks || null]);

// ---------- Dashboard ----------
async function dashboardRows(u) {
  const all = R.SEES_ALL.includes(u.role);
  const [rows] = await pool.query(`${LIST_SQL} ${all ? '' : 'WHERE ' + MINE_SQL} ORDER BY r.id DESC LIMIT 300`, all ? [] : mineParams(u));
  rows.forEach((r) => { r.actions = R.actionsFor(u, r); });
  return rows;
}

router.get('/dashboard', requireLogin, wrap(async (req, res) => {
  const u = req.user;
  if (u.role === 'WEBADMIN') {          // Web Admin manages accounts and projects and sees no requests
    const [[c]] = await pool.query('SELECT COUNT(*) AS n FROM users WHERE email_verified = 1 AND approved = 0');
    const [[p]] = await pool.query('SELECT COUNT(*) AS n FROM projects');
    return res.render('dashboard', { mode: 'webadmin', pendingUsers: c.n, projectCount: p.n });
  }
  const rows = await dashboardRows(u);
  // Salary reduction count: the person's own requests Closed without an amount submitted within 30 days.
  const reductionCount = R.REQUESTER_ROLES.includes(u.role) ? (await pool.query("SELECT COUNT(*) AS n FROM requests WHERE requester_id = ? AND status = 'CLOSED'", [u.id]))[0][0].n : 0;
  res.locals.reductionCount = Number(reductionCount);
  // Overview cards for people who submit requests: average days to liquidate and the salary reduction count.
  if (R.REQUESTER_ROLES.includes(u.role)) res.locals.liqCards = { avg: R.average((await liquidatedRows(u.id)).map((r) => r.days)), closed: res.locals.reductionCount };
  // Released budgets: the Admin sees all of them, a requester sees their own.
  const showReleased = u.role === 'ADMIN' || R.REQUESTER_ROLES.includes(u.role);
  const released = showReleased ? rows.filter((r) => R.DONE.includes(r.status) && (u.role === 'ADMIN' || r.requester_id === u.id)) : [];

  if (R.AE_LIKE_ROLES.includes(u.role)) {   // Account Executive, Logistics, Purchasing, Project Supervisor, Base Leader: four counters, and where each request is
    const own = rows.filter((r) => r.requester_id === u.id);
    const outstanding = R.outstandingCents(rows, u.id);
    return res.render('dashboard', {
      mode: 'ae', released,
      cards: R.AE_CARDS.map((c) => ({ ...c, count: R.cardRows(c.key, own).rows.length })),
      returnedCount: own.filter((r) => r.status === 'RETURNED').length,
      track: own.filter((r) => R.OPEN.includes(r.status) || r.status === 'RETURNED'),
      toLiquidate: rows.filter((r) => r.actions.includes('submitliq')),
      outstanding, limitCents: R.LIMIT_CENTS, blocked: R.overLimit(outstanding),
    });
  }
  res.render('dashboard', { mode: 'staff', mine: rows.filter((r) => r.actions.length), stats: R.dashboardStats(rows), released, showReleased });
}));

// A dashboard card opens the list of the requests it counts.
router.get('/dashboard/list/:key', requireLogin, requireRole(...R.REQUESTER_ROLES, 'FIN', 'ADMIN'), wrap(async (req, res) => {
  const isAe = R.AE_LIKE_ROLES.includes(req.user.role);
  const key = String(req.params.key);
  if ((isAe ? R.AE_CARDS : R.STAFF_CARDS).every((c) => c.key !== key)) return notFound(res);
  const all = await dashboardRows(req.user);
  const { card, rows } = R.cardRows(key, isAe ? all.filter((r) => r.requester_id === req.user.id) : all);
  res.render('request-list', { title: card.label, rows, showWhere: isAe });
}));

// ---------- Requests list (All requests / My requests), with search by JO No. and project name ----------
router.get('/requests', requireLogin, requireRole(...R.REQUESTER_ROLES, 'FIN', 'ADMIN', 'WEBADMIN'), wrap(async (req, res) => {
  const u = req.user;
  const canCreate = R.REQUESTER_ROLES.includes(u.role);
  const tab = req.query.tab === 'mine' && canCreate ? 'mine' : 'all';
  const q = String(req.query.q || '').trim().slice(0, 100);
  const conds = [], params = [];
  if (tab === 'mine') { conds.push('r.requester_id = ?'); params.push(u.id); }
  else if (!R.SEES_ALL.includes(u.role)) { conds.push(MINE_SQL); params.push(...mineParams(u)); }
  const like = (t) => '%' + t.replace(/[\\%_]/g, (c) => '\\' + c) + '%';
  if (q) {
    conds.push('(r.jo_no LIKE ? OR r.project_name LIKE ? OR r.ref_no LIKE ?)');
    params.push(like(q), like(q), like(q));
  }
  // Advanced filter: JO No., status and type of request.
  const text = (k) => String(req.query[k] || '').trim().slice(0, 100);
  const f = {
    jo: text('jo'),
    status: R.STATUS[req.query.status] ? req.query.status : '',
    type: R.TYPES.includes(req.query.type) ? req.query.type : '',
  };
  if (f.jo) { conds.push('r.jo_no LIKE ?'); params.push(like(f.jo)); }
  if (f.status) { conds.push('r.status = ?'); params.push(f.status); }
  if (f.type) { conds.push('r.request_type = ?'); params.push(f.type); }
  const active = Object.values(f).filter((v) => v !== '').length;
  // Year the request was made (Philippine time). Default: this year; "all" shows every year.
  const thisYear = Number(R.refYear());
  const [[first]] = await pool.query('SELECT MIN(created_at) AS d FROM requests');
  const firstYear = first.d ? Math.min(Number(R.refYear(first.d)), thisYear) : thisYear;
  const years = [];
  for (let y = thisYear; y >= firstYear; y--) years.push(y);
  const year = req.query.year === 'all' ? 'all' : years.includes(Number(req.query.year)) ? Number(req.query.year) : thisYear;
  // Month within the chosen year (needs a year; "All years" ignores it).
  const m = Number(req.query.month);
  const month = year !== 'all' && Number.isInteger(m) && m >= 1 && m <= 12 ? m : '';
  if (year !== 'all') {
    const pad = (n) => String(n).padStart(2, '0');
    const start = month ? `${year}-${pad(month)}-01` : `${year}-01-01`;
    const end = month ? (month === 12 ? `${year + 1}-01-01` : `${year}-${pad(month + 1)}-01`) : `${year + 1}-01-01`;
    conds.push('r.created_at >= ? AND r.created_at < ?');
    params.push(new Date(`${start}T00:00:00+08:00`), new Date(`${end}T00:00:00+08:00`));
  }
  // Keeps the search, year, month and filters when switching between All requests and My requests.
  const keep = new URLSearchParams(Object.entries({ q, year, month, ...f }).filter(([, v]) => v !== '')).toString();
  const LIMIT = 1000;
  const [rows] = await pool.query(`${LIST_SQL} ${conds.length ? 'WHERE ' + conds.join(' AND ') : ''} ORDER BY r.id DESC LIMIT ${LIMIT}`, params);
  const showTabs = ['AM', 'GM'].includes(u.role);          // only Account / General Managers get the All / My requests tabs
  res.render('requests', { rows, tab, canCreate, showTabs, q, f, active, keep, year, years, month, capped: rows.length === LIMIT, TYPES: R.TYPES });
}));

// ---------- New request ----------
router.get('/requests/new', requireLogin, asRequester, wrap(async (req, res) => {
  if (limitApplies(req.user)) {
    const c = await outstandingOf(req.user.id);
    if (R.overLimit(c)) { req.flash('error', limitMessage(c)); return res.redirect('/liquidation'); }
  }
  await renderForm(res, req, 200, {
    mode: 'new', action: '/requests',
    form: { type: R.TYPES[0], projectId: null, approverId: null, activityDate: '', purpose: '', rows: [R.blankRow()] },
  });
}));

const filesLost = (req, errors) => { if ((req.files || []).length) errors.push('Your files were not saved because of the errors above. Please attach them again.'); };

router.post('/requests', requireLogin, asRequester, up.receive('/requests/new'), verifyCsrfBody, wrap(async (req, res) => {
  if (limitApplies(req.user)) {
    const c = await outstandingOf(req.user.id);
    if (R.overLimit(c)) { up.removeFiles(req.files); req.flash('error', limitMessage(c)); return res.redirect('/liquidation'); }
  }
  const { p, errors, project, approver, uploaded, newAtts } = await prepare(req, []);
  if (errors.length) {
    filesLost(req, errors);
    up.removeFiles(req.files);
    errors.forEach((e) => res.flashNow('error', e));
    return renderForm(res, req, 400, { mode: 'new', action: '/requests', form: echo(p, req.body) });
  }
  let saved;
  try {
    saved = await txRetry(async (c) => {
      const ref = await nextRef(c);
      const [r] = await c.query('INSERT INTO requests (request_type, jo_no, project_name, ref_no, requester_id, approver_id, liquidator_id, activity_date, purpose, total, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        [p.type, project.jo_no, project.project_name, ref, req.user.id, approver ? approver.id : null, req.user.id, p.activityDate, p.purpose, R.toDecimal(p.totalCents), R.firstStatus(req.user.role)]);
      await c.query(INSERT_ITEMS, [itemValues(r.insertId, p.items)]);
      if (newAtts.length) await c.query(INSERT_ATTACHMENTS, [newAtts.map((a) => [r.insertId, a.file, a.original, a.size])]);
      await addHistory(c, r.insertId, req.user.id, 'SUBMITTED');
      return { id: r.insertId, ref };
    });
  } catch (e) { up.removeStored(uploaded); throw e; }
  const first = await firstReviewers(req.user, approver);
  notify(first.people, saved.id, `Request ${saved.ref} needs your ${approver || req.user.role === 'AM' ? 'approval' : 'Finance review'}`,
    [`${req.user.name} (${ROLES[req.user.role]}) submitted ${saved.ref} (${p.type}, ${project.project_name}, ${R.money(p.totalCents / 100)}, activity date ${p.activityDate}).`], 'mail');
  req.flash('success', `Request ${saved.ref} submitted to ${first.label}.`);
  res.redirect('/dashboard');
}));

// ---------- View one request (every approve / return / release / liquidate happens here) ----------
router.get('/requests/:id', requireLogin, wrap(async (req, res) => {
  const id = idOf(req);
  const r = id && await loadRequest(id);
  if (!r || !R.canView(req.user, r)) return notFound(res);
  const [items] = await pool.query('SELECT * FROM request_items WHERE request_id = ? ORDER BY line_no', [id]);
  const [history] = await pool.query(
    'SELECT h.action, h.remarks, h.created_at, u.full_name, u.role FROM request_history h LEFT JOIN users u ON u.id = h.actor_id WHERE h.request_id = ? ORDER BY h.id', [id]);
  r.actions = R.actionsFor(req.user, r);
  const releasedBy = history.find((h) => h.action === 'RELEASED') || null;
  const liquidatedBy = [...history].reverse().find((h) => h.action === 'LIQUIDATED') || null;
  // Possible duplicates: same JO No. and amount within 30 days (shown to everyone but the requester).
  const [similar] = await pool.query(
    "SELECT id, ref_no FROM requests WHERE id <> ? AND jo_no = ? AND total = ? AND status <> 'RETURNED' AND ABS(DATEDIFF(created_at, ?)) <= 30 LIMIT 5",
    [id, r.jo_no, r.total, r.created_at]);
  res.render('request-detail', {
    r, items, history, releasedBy, liquidatedBy, similar, attachments: await attachmentsOf(id), receipts: await receiptsOf(id),
    routeText: R.routeText(r), maxAttachments: R.MAX_ATTACHMENTS,
    hasPhotos: items.some((i) => i.photo_file), canEdit: r.status === 'RETURNED' && r.requester_id === req.user.id,
    admin: req.user.role === 'WEBADMIN' ? await adminToolsFor(r) : null,
    modal: req.query.modal === '1',          // opened in the View details popup: no side menu
  });
}));

// ---------- Web Admin tools on a request: change the approver, move it back to an earlier step ----------
const WEBADMIN = requireRole('WEBADMIN');
// While a request is still moving: its first-level approver can be changed.
const CAN_REASSIGN = R.OPEN.concat(['RELEASED']);
// People who can be a request's first-level approver: Account Managers and General Managers of the requester's AG.
const approverChoices = async (r) => (r.requester_ag == null ? [] : (await pool.query(
  "SELECT id, full_name, email, role FROM users WHERE role IN ('AM','GM') AND ag_no = ? AND id <> ? AND email_verified = 1 AND approved = 1 AND frozen = 0 ORDER BY role, full_name",
  [r.requester_ag, r.requester_id]))[0]);
async function adminToolsFor(r) {
  const reassign = R.hasFirstLevel(r) && CAN_REASSIGN.includes(r.status);
  return { reassign, hasApprover: R.hasFirstLevel(r), approvers: reassign ? await approverChoices(r) : [], earlier: R.earlierSteps(r) };
}

router.post('/requests/:id/admin/approver', requireLogin, WEBADMIN, wrap(async (req, res) => {
  const id = idOf(req);
  const r = id && await loadRequest(id);
  if (!r) return notFound(res);
  const back = `/requests/${id}`;
  if (!R.hasFirstLevel(r) || !CAN_REASSIGN.includes(r.status)) { req.flash('error', 'The approver of this request cannot be changed now.'); return res.redirect(back); }
  const pick = (await approverChoices(r)).find((p) => p.id === Number(req.body.approver_id));
  if (!pick) { req.flash('error', 'Choose an Account Manager or General Manager of the requester\'s AG.'); return res.redirect(back); }
  if (pick.id === r.approver_id) { req.flash('error', `${pick.full_name} is already the approver.`); return res.redirect(back); }
  // A General Manager as first-level approver skips the separate GM step, so a request waiting there moves on to Finance.
  const to = r.status === 'PENDING_GM' && pick.role === 'GM' ? 'PENDING_FINANCE' : r.status;
  try {
    await tx(async (c) => {
      const [u] = await c.query('UPDATE requests SET approver_id = ? WHERE id = ? AND status = ? AND approver_id = ?', [pick.id, id, r.status, r.approver_id]);
      if (u.affectedRows !== 1) throw new Stale();
      if (to !== r.status) await c.query('UPDATE requests SET status = ? WHERE id = ?', [to, id]);
      await addHistory(c, id, req.user.id, 'APPROVER_CHANGED', `Approver changed from ${r.approver_name} to ${pick.full_name} (${ROLES[pick.role]}).`);
    });
  } catch (e) {
    if (e instanceof Stale) { req.flash('error', 'This request changed in the meantime. Please try again.'); return res.redirect(back); }
    throw e;
  }
  const ref = R.refNo(r);
  if (r.status === 'PENDING_APPROVAL' || (r.status === 'PENDING_AMOUNT_REVIEW' && R.amountRoute(r) === 'approver')) {
    notify({ id: pick.id, email: pick.email }, id, `${ref} is now assigned to you for approval`, [`The Web Admin made you the approver of ${ref}.`]);
  }
  notify({ id: r.requester_id, email: r.requester_email }, id, `${ref}: the approver is now ${pick.full_name}`, [], 'app');
  req.flash('success', `${ref}: approver changed to ${pick.full_name}.`);
  res.redirect(back);
}));

router.post('/requests/:id/admin/rewind', requireLogin, WEBADMIN, wrap(async (req, res) => {
  const id = idOf(req);
  const r = id && await loadRequest(id);
  if (!r) return notFound(res);
  const back = `/requests/${id}`;
  const to = String(req.body.to || '');
  if (!R.earlierSteps(r).includes(to)) { req.flash('error', 'Choose one of the earlier steps of this request.'); return res.redirect(back); }
  const reason = String(req.body.remarks || '').replace(/\r\n/g, '\n').trim();
  if (reason.length < 3 || reason.length > 500) { req.flash('error', 'Write the reason for moving it back (3 to 500 characters).'); return res.redirect(back); }
  const clear = R.clearForStep(to);
  try {
    await tx(async (c) => {
      const [u] = await c.query(`UPDATE requests SET status = ?, return_remarks = NULL${clear.length ? ', ' + clear.join(', ') : ''} WHERE id = ? AND status = ?`, [to, id, r.status]);
      if (u.affectedRows !== 1) throw new Stale();
      await addHistory(c, id, req.user.id, 'MOVED_BACK', `Moved back from "${R.STATUS[r.status]}" to "${R.STATUS[to]}". Reason: ${reason}`);
    });
  } catch (e) {
    if (e instanceof Stale) { req.flash('error', 'This request changed in the meantime. Please try again.'); return res.redirect(back); }
    throw e;
  }
  const ref = R.refNo(r);
  notify({ id: r.requester_id, email: r.requester_email }, id, `${ref} was moved back to "${R.STATUS[to]}" by the Web Admin`, [`Reason: ${reason}`]);
  req.flash('success', `${ref} moved back to "${R.STATUS[to]}".`);
  res.redirect(back);
}));

// ---------- Edit a returned request and resubmit ----------
router.get('/requests/:id/edit', requireLogin, asRequester, wrap(async (req, res) => {
  const id = idOf(req);
  const r = id && await loadRequest(id);
  if (!r || r.requester_id !== req.user.id) return notFound(res);
  if (r.status !== 'RETURNED') { req.flash('error', 'Only a returned request can be edited.'); return res.redirect(`/requests/${id}`); }
  const [items] = await pool.query('SELECT * FROM request_items WHERE request_id = ? ORDER BY line_no', [id]);
  const [[proj]] = await pool.query('SELECT id FROM projects WHERE jo_no = ?', [r.jo_no]);
  await renderForm(res, req, 200, {
    mode: 'edit', action: `/requests/${id}/resubmit`, refLabel: R.refNo(r), remarks: r.return_remarks,
    attachments: await attachmentsOf(id),
    form: {
      type: r.request_type, projectId: proj ? proj.id : null, approverId: r.approver_id, activityDate: r.activity_ymd || '', purpose: r.purpose,
      rows: items.map((i) => ({ category: i.category, particular: i.particular, qty: String(i.quantity), unit_cost: String(i.unit_cost), acc_no: i.account_no, acc_name: i.account_name, designation: i.designation })),
    },
  });
}));

router.post('/requests/:id/resubmit', requireLogin, asRequester,
  up.receive((req) => `/requests/${Number(req.params.id) || 0}/edit`), verifyCsrfBody, wrap(async (req, res) => {
    const id = idOf(req);
    const r = id && await loadRequest(id);
    if (!r || r.requester_id !== req.user.id) { up.removeFiles(req.files); return notFound(res); }
    if (r.status !== 'RETURNED') { up.removeFiles(req.files); req.flash('error', 'Only a returned request can be resubmitted.'); return res.redirect(`/requests/${id}`); }

    const [old] = await pool.query('SELECT photo_file FROM request_items WHERE request_id = ? AND photo_file IS NOT NULL', [id]);
    const existingAtts = await attachmentsOf(id);
    const { p, errors, project, approver, uploaded, newAtts, removedAtts } = await prepare(req, existingAtts);
    if (errors.length) {
      filesLost(req, errors);
      up.removeFiles(req.files);
      errors.forEach((e) => res.flashNow('error', e));
      return renderForm(res, req, 400, { mode: 'edit', action: `/requests/${id}/resubmit`, refLabel: R.refNo(r), remarks: r.return_remarks, form: echo(p, req.body), attachments: existingAtts });
    }
    let ref = R.refNo(r);
    try {
      await txRetry(async (c) => {
        // The JV No. stays the same when a request is resubmitted, even with another JO No.
        let seqCols = '', seqVals = [];
        if (!r.ref_no) {
          ref = await nextRef(c);
          seqCols = ', ref_no = ?'; seqVals = [ref];
        }
        const [u] = await c.query(
          `UPDATE requests SET request_type = ?, jo_no = ?, project_name = ?${seqCols}, approver_id = ?, ae_reviewer_id = NULL, liquidator_id = requester_id, activity_date = ?, purpose = ?, total = ?, status = ?, return_remarks = NULL WHERE id = ? AND requester_id = ? AND status = 'RETURNED'`,
          [p.type, project.jo_no, project.project_name, ...seqVals, approver ? approver.id : null, p.activityDate, p.purpose, R.toDecimal(p.totalCents), R.firstStatus(req.user.role), id, req.user.id]);
        if (u.affectedRows !== 1) throw new Stale();
        await c.query('DELETE FROM request_items WHERE request_id = ?', [id]);
        await c.query(INSERT_ITEMS, [itemValues(id, p.items)]);
        if (removedAtts.length) await c.query('DELETE FROM request_attachments WHERE request_id = ? AND id IN (?)', [id, removedAtts.map((a) => a.id)]);
        if (newAtts.length) await c.query(INSERT_ATTACHMENTS, [newAtts.map((a) => [id, a.file, a.original, a.size])]);
        await addHistory(c, id, req.user.id, 'RESUBMITTED', ref !== R.refNo(r) ? `New reference ${ref} (was ${R.refNo(r)})` : null);
      });
    } catch (e) {
      up.removeStored(uploaded);
      if (e instanceof Stale) { req.flash('error', 'This request changed in the meantime. Please review it again.'); return res.redirect(`/requests/${id}`); }
      throw e;
    }
    // Old payment photos are no longer part of the form, so they are removed with the old items.
    up.removeStored(old.map((o) => o.photo_file).concat(removedAtts.map((a) => a.stored_name)));
    const first = await firstReviewers(req.user, approver);
    notify(first.people, id, `Request ${ref} was resubmitted`, [`${req.user.name} corrected and resubmitted ${ref} (${R.money(p.totalCents / 100)}).`], 'mail');
    req.flash('success', `Request ${ref} resubmitted to ${first.label}.`);
    res.redirect('/dashboard');
  }));

// ---------- Approve / return / release / liquidation steps (buttons only on the details page) ----------
const FIRST = (u, r) => R.APPROVER_ROLES.includes(u.role) && r.approver_id === u.id && (r.requester_id !== u.id || u.role === 'GM');   // older requests: a GM could pick themselves
const GENERAL_MANAGER = (u, r) => u.role === 'GM' && u.id !== r.requester_id && R.inGroup(u, r.requester_ag);      // a General Manager of the requester's AG group
const FINANCE = (u) => u.role === 'FIN';
const ADMIN = (u) => u.role === 'ADMIN';
const REQUESTER = (u, r) => r.requester_id === u.id;
const AMOUNT_REVIEWER = (u, r) => R.isAmountReviewer(u, r);      // the request's AM (or a GM of the AG for an AM requester)
const STEPS = {
  approve: [
    { from: 'PENDING_APPROVAL', to: (u) => R.afterFirstLevel(u.role), log: 'APPROVED', who: FIRST },      // AM -> GM; (older requests) GM -> Finance
    { from: 'PENDING_GM', to: 'PENDING_FINANCE', log: 'GM_APPROVED', who: GENERAL_MANAGER },
    { from: 'PENDING_FINANCE', to: 'PENDING_RELEASE', log: 'FINANCE_APPROVED', who: FINANCE },
  ],
  return: [
    { from: 'PENDING_APPROVAL', to: 'RETURNED', log: 'RETURNED', who: FIRST },
    { from: 'PENDING_GM', to: 'RETURNED', log: 'RETURNED', who: GENERAL_MANAGER },
    { from: 'PENDING_FINANCE', to: 'RETURNED', log: 'RETURNED', who: FINANCE },
  ],
  // Release starts the 30-day aging, counted from the later of today and the activity date.
  release: [{ from: 'PENDING_RELEASE', to: 'RELEASED', log: 'RELEASED', who: ADMIN,
    set: () => [", aging_from = IF(activity_date IS NOT NULL AND activity_date > CURDATE(), TIMESTAMP(activity_date), NOW()), aging_warned = 0", []] }],
  // The requester submitted the amount spent (POST /requests/:id/liquidation). The AM checks it, may edit it, and approves.
  // From here the approved amount counts in the JO's Budget Balance.
  amountok: [{ from: 'PENDING_AMOUNT_REVIEW', to: 'PENDING_LIQ_REVIEW', log: 'AMOUNT_APPROVED', who: AMOUNT_REVIEWER,
    set: (ctx) => [', liq_approved_amount = ?, liq_approved_at = NOW()', [R.toDecimal(ctx.amountCents)]] }],
  amountback: [{ from: 'PENDING_AMOUNT_REVIEW', to: 'RELEASED', log: 'AMOUNT_RETURNED', who: AMOUNT_REVIEWER }],          // back to the requester to correct
  // Finance confirms the approved amount (it cannot edit it) and the system compares it with the released budget:
  //   equal -> Liquidated; over -> Admin releases the reimbursement; under -> the requester returns the unspent money.
  // For a General Manager requester there is no AM step: the amount counts in the Budget Balance from here.
  liquidate: [{ from: 'PENDING_LIQ_REVIEW', to: (u, r, ctx) => R.settleStatus(ctx.balanceCents), log: 'LIQUIDATED', who: FINANCE,
    set: (ctx) => [', liquidated_amount = ?, balance = ?, liq_approved_amount = ?, liq_approved_at = COALESCE(liq_approved_at, NOW())',
      [R.toDecimal(ctx.amountCents), R.toDecimal(ctx.balanceCents), R.toDecimal(ctx.amountCents)]] }],
  // Finance returns the amount to the AM (or, for a General Manager requester, to the requester). It stops counting in the Budget Balance.
  sendback: [{ from: 'PENDING_LIQ_REVIEW', to: (u, r) => (R.amountRoute(r) === 'finance' ? 'RELEASED' : 'PENDING_AMOUNT_REVIEW'), log: 'LIQ_SENT_BACK', who: FINANCE,
    set: () => [', liq_approved_amount = NULL, liq_approved_at = NULL', []] }],
  topup: [{ from: 'PENDING_TOPUP', to: 'PENDING_RECEIPT', log: 'REIMBURSED', who: ADMIN }],                       // over: Admin releases the reimbursement -> Requester
  receive: [{ from: 'PENDING_RECEIPT', to: 'LIQUIDATED', log: 'RECEIPT_CONFIRMED', who: REQUESTER }],              // the requester confirms: done
  giveback: [{ from: 'PENDING_RETURN', to: 'PENDING_CONFIRM', log: 'BALANCE_RETURNED', who: REQUESTER }],          // under: Requester -> Admin
  confirm: [{ from: 'PENDING_CONFIRM', to: 'LIQUIDATED', log: 'BALANCE_CONFIRMED', who: ADMIN }],                  // the Admin confirms: done
};
const WITH_REMARKS = ['return', 'sendback', 'amountback'];
// Steps that need proof of payment attached (deposit slip, transfer screenshot ...): stored as kind 'proof'.
const WITH_PROOF = ['topup', 'giveback'];

// People who approve the amount spent of a request.
async function amountReviewers(r) {
  const route = R.amountRoute(r);
  if (route === 'approver') return { id: r.approver_id, email: r.approver_email };
  if (route === 'gm') return usersOf('GM', r.requester_ag);
  return usersOf('FIN');
}

// Where to go after an action: the dashboard / liquidation list, the page the View details popup was opened from, or the request.
function afterAction(req, back) {
  const page = String(req.body.page || '');
  if (req.body.from === 'dashboard') return '/dashboard';
  if (req.body.from === 'liquidation') return '/liquidation';
  if (req.body.from === 'popup' && /^\/(?!\/)[\w\-\/]*(\?[\w\-=&%.+]*)?$/.test(page)) return page;
  return back;
}

const step = (name) => wrap(async (req, res) => {
  const id = idOf(req);
  const r = id && await loadRequest(id);
  if (!r || !R.canView(req.user, r)) { up.removeFiles(req.files); return notFound(res); }
  const back = `/requests/${id}`;
  const t = STEPS[name].find((s) => s.from === r.status);
  if (!t || !t.who(req.user, r)) { up.removeFiles(req.files); req.flash('error', 'That action is not available on this request right now.'); return res.redirect(back); }
  let proof = [];
  if (WITH_PROOF.includes(name)) {
    const files = up.collectAttachments(req);
    const problem = files.error || (!files.attachments.length ? `Attach the ${name === 'giveback' ? 'proof of return' : 'reimbursement proof'} (JPG, PNG, WEBP, PDF or Excel).`
      : files.attachments.length > R.MAX_ATTACHMENTS ? `Attach up to ${R.MAX_ATTACHMENTS} files at a time.` : null);
    if (problem) { up.removeFiles(req.files); req.flash('error', problem); return res.redirect(`${back}#return`); }
    proof = files.attachments;
  }
  const done = afterAction(req, back);     // where to go afterwards

  const ctx = {};
  if (name === 'amountok') {          // the AM may edit the amount before approving it
    ctx.amountCents = R.toCents(req.body.approved_amount);
    if (ctx.amountCents === null) { req.flash('error', 'Enter the amount spent, for example 1,250.50.'); return res.redirect(`${back}#return`); }
  }
  if (name === 'liquidate') {         // Finance confirms the amount the AM approved (the submitted amount for a GM requester)
    ctx.amountCents = R.cents(r.liq_approved_amount != null ? r.liq_approved_amount : r.liq_submitted_amount);
    ctx.balanceCents = R.cents(r.total) - ctx.amountCents;
  }
  const to = typeof t.to === 'function' ? t.to(req.user, r, ctx) : t.to;
  const remarks = String(req.body.remarks || '').replace(/\r\n/g, '\n').trim() || null;
  const withRemarks = WITH_REMARKS.includes(name);
  if (withRemarks && (!remarks || remarks.length < 3 || remarks.length > 500)) { req.flash('error', 'Write the reason for returning it (3 to 500 characters).'); return res.redirect(`${back}#return`); }
  if (remarks && remarks.length > 500) { req.flash('error', 'Remarks are too long (500 characters max).'); return res.redirect(`${back}#return`); }
  const balText = (c) => (c === 0 ? 'Equal to the released budget: liquidated.' : c < 0 ? `Over by ${R.money(-c / 100)}: the Admin releases the reimbursement to the requester.` : `Under by ${R.money(c / 100)}: the requester returns the unspent money to the Admin.`);
  const submitted = R.cents(r.liq_submitted_amount);
  const log = name === 'liquidate' ? `Confirmed ${R.money(ctx.amountCents / 100)} spent of ${R.money(r.total)} released. ${balText(ctx.balanceCents)}${remarks ? ' Remarks: ' + remarks : ''}`
    : name === 'amountok' ? `Approved ${R.money(ctx.amountCents / 100)} spent${ctx.amountCents !== submitted ? ` (edited from ${R.money(submitted / 100)})` : ''}.${remarks ? ' Remarks: ' + remarks : ''}`
    : name === 'topup' ? `Released a reimbursement of ${R.money(Math.abs(Number(r.balance)))}. ${proof.length} proof file(s) attached.`
    : name === 'giveback' ? `Returned ${R.money(Math.abs(Number(r.balance)))} to the Admin. ${proof.length} proof file(s) attached.`
    : withRemarks ? remarks : (remarks || null);
  try {
    await tx(async (c) => {
      const [extra, extraParams] = t.set ? t.set(ctx) : ['', []];
      const [u] = await c.query(`UPDATE requests SET status = ?, return_remarks = ?${extra} WHERE id = ? AND status = ?`,
        [to, withRemarks ? remarks : null, ...extraParams, id, t.from]);
      if (u.affectedRows !== 1) throw new Stale();       // someone else acted first; also stops a double click
      if (proof.length) await c.query('INSERT INTO liquidation_receipts (request_id, stored_name, original_name, size_bytes, uploaded_by, kind) VALUES ?', [proof.map((a) => [id, a.file, a.original, a.size, req.user.id, 'proof'])]);
      await addHistory(c, id, req.user.id, t.log, log);
    });
  } catch (e) {
    up.removeFiles(req.files);
    if (e instanceof Stale) { req.flash('error', 'This request was already updated by someone else.'); return res.redirect(back); }
    throw e;
  }

  const ref = R.refNo(r), amount = R.money(r.total);
  const requester = { id: r.requester_id, email: r.requester_email };
  if (name === 'return') notify(requester, id, `Request ${ref} was returned`, [`${req.user.name} returned ${ref}.`, `Reason: ${remarks}`, 'Edit it and resubmit from the portal.'], 'mail');
  else if (name === 'amountback') notify(requester, id, `The amount spent for ${ref} was returned to you`, [`${req.user.name} returned the amount spent you submitted for ${ref}.`, `Reason: ${remarks}`, 'Correct it and submit the amount again from the portal.'], 'mail');
  else if (name === 'sendback') {
    if (to === 'RELEASED') notify(requester, id, `Finance returned the amount spent for ${ref}`, [`Finance returned the amount spent for ${ref}.`, `Reason: ${remarks}`, 'Correct it and submit the amount again from the portal.'], 'mail');
    else notify(await amountReviewers(r), id, `Finance returned the amount spent for ${ref}`, [`Finance returned the amount spent for ${ref} to you.`, `Reason: ${remarks}`, 'Check it again and approve it from the portal.'], 'mail');
  } else if (to === 'PENDING_GM') notify(await usersOf('GM', r.requester_ag), id, `Request ${ref} needs General Manager approval`, [`${ref} (${amount}) was approved by ${req.user.name} (Account Manager) and now needs a General Manager's approval.`], 'mail');
  else if (to === 'PENDING_FINANCE') notify(await usersOf('FIN'), id, `Request ${ref} is ready for Finance review`, [`${ref} (${amount}) was approved by ${req.user.name}.`], 'mail');
  else if (to === 'PENDING_RELEASE') notify(await usersOf('ADMIN'), id, `Request ${ref} is ready for budget release`, [`${ref} (${amount}) was approved by Finance.`], 'mail');
  else if (to === 'RELEASED') {
    notify(requester, id, `Budget released for ${ref}`, [`The budget for ${ref} (${amount}) has been released.`,
      `After the activity, submit the amount spent and the liquidation topsheet with Submit amount on the request. If no amount is submitted within ${R.AGING_DAYS} days, the request is Closed.`]);
  } else if (to === 'PENDING_LIQ_REVIEW') {
    notify(await usersOf('FIN'), id, `Amount spent for ${ref} is ready to confirm`, [`${req.user.name} approved ${R.money(ctx.amountCents / 100)} spent for ${ref} (${amount} released).`, 'Confirm it from the Liquidation tab.'], 'mail');
    notify(requester, id, `${req.user.name} approved the amount spent for ${ref}: now with Finance`, [], 'app');
  } else if (to === 'PENDING_TOPUP') {
    const extra = R.money(-ctx.balanceCents / 100);
    notify(await usersOf('ADMIN'), id, `Request ${ref} needs a reimbursement of ${extra}`, [`Finance confirmed ${ref}: ${extra} was spent over the ${amount} released.`, 'Release the reimbursement from its details page or the Liquidation tab.'], 'mail');
    notify(requester, id, `${ref}: ${extra} over the released amount will be reimbursed`, [`Finance confirmed the amount spent for ${ref}. ${extra} was spent over the ${amount} released.`, 'The Admin releases the reimbursement, then you confirm receiving it.']);
  } else if (to === 'PENDING_RECEIPT') {
    notify(requester, id, `Reimbursement released for ${ref}: confirm you received it`, [`The Admin released the reimbursement for ${ref}.`, 'Open the request and confirm that you received it.'], 'mail');
  } else if (to === 'PENDING_RETURN') {
    const left = R.money(ctx.balanceCents / 100);
    notify(requester, id, `Return ${left} unspent for ${ref}`, [`Finance confirmed the amount spent for ${ref}: ${left} of the ${amount} released was not spent.`, 'Return it to the Admin, then confirm in the portal.'], 'mail');
  } else if (to === 'PENDING_CONFIRM') {
    notify(await usersOf('ADMIN'), id, `Confirm the returned money of ${ref}`, [`${req.user.name} says the unspent money of ${ref} (${R.money(Math.abs(Number(r.balance)))}) was returned to the Admin.`, 'Confirm in the portal once you received it.'], 'mail');
  } else if (to === 'LIQUIDATED') {
    if (name === 'liquidate') notify(requester, id, `Request ${ref} was liquidated`, [`Finance confirmed the amount spent for ${ref} (${amount}). It is now liquidated.`].concat(remarks ? [`Remarks: ${remarks}`] : []));
    else if (name === 'confirm') {
      notify(requester, id, `${ref} is liquidated: the Admin confirmed the returned money`, [`The Admin confirmed receiving the unspent money of ${ref}. It is now liquidated.`]);
      notify(await usersOf('FIN'), id, `${ref} is liquidated: the Admin received the returned money`, [], 'app');
    }
    else notify(await usersOf('FIN'), id, `${ref} is liquidated: the requester confirmed receiving the reimbursement`, [`${req.user.name} confirmed receiving the reimbursement for ${ref}. It is now liquidated.`], 'app');
  }

  if (name === 'approve' && r.requester_id !== req.user.id) {      // tell the requester how far it got (bell only, no e-mail)
    const next = to === 'PENDING_GM' ? 'now with a General Manager' : to === 'PENDING_FINANCE' ? 'now with Finance' : 'now with the Admin to release the budget';
    notify(requester, id, `${ref} was approved by ${req.user.name} (${ROLES[req.user.role]}): ${next}`, [], 'app');
  }

  const msg = { return: `${ref} returned to ${r.requester_name}.`, release: `Budget released for ${ref}.`, approve: `${ref} approved.`,
    amountok: `Amount for ${ref} approved and sent to Finance.`, amountback: `Amount for ${ref} returned to ${r.requester_name}.`,
    liquidate: to === 'LIQUIDATED' ? `${ref} liquidated.` : to === 'PENDING_TOPUP' ? `${ref} confirmed. The Admin now releases the reimbursement.` : `${ref} confirmed. The requester now returns the unspent money.`,
    sendback: to === 'RELEASED' ? `Amount for ${ref} returned to ${r.requester_name}.` : `Amount for ${ref} returned to the ${R.amountRoute(r) === 'gm' ? 'General Manager' : 'Account Manager'}.`,
    topup: `Reimbursement released for ${ref}.`, receive: `${ref} is liquidated.`, giveback: `${ref}: money marked as returned. The Admin will confirm it.`, confirm: `${ref} is liquidated.` };
  req.flash('success', msg[name]);
  res.redirect(done);
});

['approve', 'return', 'release', 'amountok', 'amountback', 'liquidate', 'sendback', 'receive', 'confirm']
  .forEach((name) => router.post(`/requests/:id/${name}`, requireLogin, step(name)));
// These two carry the proof of payment: an upload form, checked like Submit amount.
WITH_PROOF.forEach((name) => router.post(`/requests/:id/${name}`, requireLogin,
  up.receive((req) => `/requests/${Number(req.params.id) || 0}#return`), verifyCsrfBody, step(name)));

// ---------- Submit amount: the requester enters the amount spent and attaches the liquidation topsheet after release ----------
router.post('/requests/:id/liquidation', requireLogin,
  up.receive((req) => `/requests/${Number(req.params.id) || 0}#return`), verifyCsrfBody, wrap(async (req, res) => {
    const id = idOf(req);
    const r = id && await loadRequest(id);
    if (!r || !R.canView(req.user, r)) { up.removeFiles(req.files); return notFound(res); }
    const back = `/requests/${id}`;
    if (r.status !== 'RELEASED' || r.requester_id !== req.user.id) { up.removeFiles(req.files); req.flash('error', 'That action is not available on this request right now.'); return res.redirect(back); }
    const files = up.collectAttachments(req);
    const amount = R.toCents(req.body.spent_amount);
    const remarks = String(req.body.remarks || '').replace(/\r\n/g, '\n').trim() || null;
    const errors = [];
    if (amount === null) errors.push('Enter the amount actually spent, for example 1,250.50.');
    if (files.error) errors.push(files.error);
    const already = (await receiptsOf(id)).filter((f) => f.kind !== 'proof').length;
    if (!files.error && files.attachments.length === 0 && already === 0) errors.push('Attach the liquidation topsheet (JPG, PNG, WEBP, PDF or Excel).');
    if (files.attachments.length > R.MAX_ATTACHMENTS) errors.push(`Attach up to ${R.MAX_ATTACHMENTS} files at a time.`);
    if (already + files.attachments.length > 20) errors.push('A request can have up to 20 liquidation topsheet files.');
    if (remarks && remarks.length > 500) errors.push('Remarks are too long (500 characters max).');
    if (errors.length) {
      up.removeFiles(req.files);
      errors.forEach((e) => req.flash('error', e));
      if ((req.files || []).length) req.flash('error', 'Your liquidation topsheet was not saved. Please attach it again.');
      return res.redirect(`${back}#return`);
    }
    const to = R.afterAmountSubmit(r);
    const uploaded = files.attachments.map((a) => a.file);
    try {
      await tx(async (c) => {
        const [u] = await c.query("UPDATE requests SET status = ?, liq_submitted_amount = ?, liq_submitted_at = NOW(), return_remarks = NULL WHERE id = ? AND status = 'RELEASED' AND requester_id = ?", [to, R.toDecimal(amount), id, req.user.id]);
        if (u.affectedRows !== 1) throw new Stale();
        if (files.attachments.length) await c.query('INSERT INTO liquidation_receipts (request_id, stored_name, original_name, size_bytes, uploaded_by, kind) VALUES ?', [files.attachments.map((a) => [id, a.file, a.original, a.size, req.user.id, 'topsheet'])]);
        await addHistory(c, id, req.user.id, 'LIQ_SUBMITTED', `Spent ${R.money(amount / 100)} of ${R.money(r.total)} released. ${files.attachments.length} liquidation topsheet file(s) attached.${remarks ? ' Remarks: ' + remarks : ''}`);
      });
    } catch (e) {
      up.removeStored(uploaded);
      if (e instanceof Stale) { req.flash('error', 'This request was already updated by someone else.'); return res.redirect(back); }
      throw e;
    }
    const ref = R.refNo(r);
    const who = to === 'PENDING_LIQ_REVIEW' ? 'Finance' : R.amountRoute(r) === 'gm' ? 'the General Managers of your AG' : r.approver_name;
    notify(await amountReviewers(r), id, `Amount spent for ${ref} is ready for your ${to === 'PENDING_LIQ_REVIEW' ? 'confirmation' : 'review'}`,
      [`${req.user.name} submitted ${R.money(amount / 100)} spent for ${ref} (${R.money(r.total)} released).`, 'Check the liquidation topsheet and approve it from the Liquidation tab.'], 'mail');
    req.flash('success', `Amount for ${ref} submitted to ${who}.`);
    res.redirect(afterAction(req, back));
  }));

// ---------- Liquidation tab: budgets waiting for liquidation, balances being settled, and completed ones ----------
async function visibleRows(u, where, params) {
  const all = R.SEES_ALL.includes(u.role);
  const conds = [where].concat(all ? [] : [MINE_SQL]);
  const [rows] = await pool.query(`${LIST_SQL} WHERE ${conds.join(' AND ')} ORDER BY r.id DESC LIMIT 500`, params.concat(all ? [] : mineParams(u)));
  rows.forEach((r) => { r.actions = R.actionsFor(u, r); });
  return rows;
}
router.get('/liquidation', requireLogin, requireRole(...R.REQUESTER_ROLES, 'FIN', 'ADMIN'), wrap(async (req, res) => {
  const u = req.user;
  const rows = await visibleRows(u, 'r.status IN (?)', [R.UNLIQUIDATED.concat(R.SETTLING, ['LIQUIDATED', 'CLOSED'])]);
  const outstanding = limitApplies(u) ? await outstandingOf(u.id) : null;
  res.render('liquidation', {
    toSubmit: rows.filter((r) => r.status === 'RELEASED'),
    inReview: rows.filter((r) => R.AMOUNT_STEPS.includes(r.status)),
    settling: rows.filter((r) => R.SETTLING.includes(r.status)),
    reimbursements: rows.filter((r) => r.status === 'PENDING_TOPUP'),
    completed: rows.filter((r) => r.status === 'LIQUIDATED').slice(0, 100),
    closed: rows.filter((r) => r.status === 'CLOSED').slice(0, 100),
    outstanding, limitCents: R.LIMIT_CENTS,
  });
}));

// ---------- Liquidation days: days from the request to Finance confirming the amount spent, and the salary reduction count ----------
// Salary reduction count = the requester's requests that were Closed because no amount was submitted within 30 days.
// Requesters see their own; Finance, Admin and General Managers see everyone, with a summary per requester.
// Liquidated requests (everyone's, or one requester's) with the days each took to liquidate.
async function liquidatedRows(userId) {
  const [rows] = await pool.query(
    `SELECT r.id, r.ref_no, r.requester_id, r.created_at, DATE_FORMAT(r.activity_date, '%Y-%m-%d') AS activity_ymd, r.status, r.total,
       u.full_name AS requester_name, u.role AS requester_role, u.ag_no AS requester_ag,
       (SELECT MAX(h.created_at) FROM request_history h WHERE h.request_id = r.id AND h.action = 'LIQUIDATED') AS finance_at
     FROM requests r JOIN users u ON u.id = r.requester_id
     WHERE EXISTS (SELECT 1 FROM request_history h WHERE h.request_id = r.id AND h.action = 'LIQUIDATED') ${userId ? 'AND r.requester_id = ?' : ''}
     ORDER BY finance_at DESC LIMIT 1000`, userId ? [userId] : []);
  rows.forEach((r) => { r.days = R.liquidationDays(r.created_at, r.finance_at); });
  return rows;
}
async function salaryReductions(userId) {
  const [rows] = await pool.query(
    `SELECT u.id, u.full_name, u.role, u.ag_no, COUNT(r.id) AS closed, COALESCE(SUM(r.total), 0) AS closed_amount
     FROM users u JOIN requests r ON r.requester_id = u.id AND r.status = 'CLOSED' ${userId ? 'WHERE u.id = ?' : ''} GROUP BY u.id`, userId ? [userId] : []);
  return rows;
}
// Liquidation days is a tab of the Liquidation page. The old addresses still work.
router.get(['/liquidation-days', '/dashboard/liquidation-days'], requireLogin, (req, res) => res.redirect('/liquidation/days' + (req.query.tab === 'mine' ? '?tab=mine' : '')));
router.get('/liquidation/days', requireLogin, requireRole(...R.REQUESTER_ROLES, 'FIN', 'ADMIN'), wrap(async (req, res) => {
  const u = req.user;
  const all = R.SEES_ALL.includes(u.role);
  const isRequester = R.REQUESTER_ROLES.includes(u.role);
  const tab = all && isRequester && req.query.tab === 'mine' ? 'mine' : all ? 'all' : 'mine';
  const rows = await liquidatedRows(tab === 'mine' ? u.id : null);
  const reductions = await salaryReductions(tab === 'mine' ? u.id : null);
  // Per requester: how many were liquidated, the average days, and the salary reduction count.
  const people = new Map();
  rows.forEach((r) => {
    if (!people.has(r.requester_id)) people.set(r.requester_id, { id: r.requester_id, name: r.requester_name, role: r.requester_role, ag: r.requester_ag, days: [], closed: 0, closedAmount: 0 });
    people.get(r.requester_id).days.push(r.days);
  });
  reductions.forEach((x) => {
    if (!people.has(x.id)) people.set(x.id, { id: x.id, name: x.full_name, role: x.role, ag: x.ag_no, days: [], closed: 0, closedAmount: 0 });
    Object.assign(people.get(x.id), { closed: Number(x.closed), closedAmount: Number(x.closed_amount) });
  });
  const summary = [...people.values()].map((p) => ({ ...p, count: p.days.length, avg: R.average(p.days) }))
    .sort((a, b) => b.closed - a.closed || (b.avg || 0) - (a.avg || 0));
  res.render('liquidation-days', { rows, summary, tab, all, isRequester, avg: R.average(rows.map((r) => r.days)) });
}));

// ---------- Reports: totals by project and by requester, with a CSV download ----------
const csvCell = (v) => { const s = String(v == null ? '' : v); return /^[=+\-@\t\r]/.test(s) ? `"'${s.replace(/"/g, '""')}"` : /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
function readRange(q) {
  const ok = (d) => (/^\d{4}-\d{2}-\d{2}$/.test(String(d || '')) ? String(d) : '');
  const jo = String(q.jo || '').trim().slice(0, 30);
  const ag = R.AG_GROUPS.includes(Number(q.ag)) ? Number(q.ag) : '';
  const status = R.STATUS[q.status] ? String(q.status) : '';
  return { from: ok(q.from), to: ok(q.to), jo, ag, status };
}
router.get('/reports', requireLogin, requireRole(...R.REQUESTER_ROLES, 'FIN', 'ADMIN'), wrap(async (req, res) => {
  const u = req.user;
  const range = readRange(req.query);
  const conds = ['1 = 1'], params = [];
  if (range.from) { conds.push('r.created_at >= ?'); params.push(range.from + ' 00:00:00'); }
  if (range.to) { conds.push('r.created_at < DATE_ADD(?, INTERVAL 1 DAY)'); params.push(range.to); }
  if (range.jo) { conds.push('r.jo_no = ?'); params.push(range.jo); }
  if (range.ag) { conds.push('u.ag_no = ?'); params.push(range.ag); }
  if (range.status) { conds.push('r.status = ?'); params.push(range.status); }
  const rows = await visibleRows(u, conds.join(' AND '), params);
  // Aging: released requests with no amount submitted, from day 15 (warned) until they close on day 30.
  const now = Date.now();
  const aging = (await visibleRows(u, "r.status = 'RELEASED' AND r.liq_submitted_at IS NULL", []))
    .map((r) => ({ r, a: R.agingOf(r, now) })).filter((x) => x.a && x.a.warned).sort((x, y) => x.a.daysLeft - y.a.daysLeft);
  const sum = (list, f) => list.reduce((a, r) => a + R.cents(f(r)), 0) / 100;
  const group = (keyOf, labelOf) => {
    const m = new Map();
    rows.forEach((r) => { const k = keyOf(r); if (!m.has(k)) m.set(k, { label: labelOf(r), rows: [] }); m.get(k).rows.push(r); });
    return [...m.values()].map((g) => ({
      label: g.label, count: g.rows.length,
      pending: g.rows.filter((r) => R.PENDING.includes(r.status)).length,
      requested: sum(g.rows, (r) => r.total),
      released: sum(g.rows.filter((r) => R.DONE.includes(r.status)), (r) => r.total),
      unliquidated: sum(g.rows.filter((r) => R.UNLIQUIDATED.includes(r.status)), (r) => r.total),
      liquidated: sum(g.rows.filter((r) => r.liquidated_amount != null), (r) => r.liquidated_amount),
    })).sort((a, b) => b.released - a.released);
  };
  // Spending per project (JO No.): released budgets, liquidated amounts, still waiting for liquidation, unspent balances.
  const spendMap = new Map();
  rows.filter((r) => R.DONE.includes(r.status)).forEach((r) => {
    if (!spendMap.has(r.jo_no)) spendMap.set(r.jo_no, { jo_no: r.jo_no, project_name: r.project_name, rows: [] });
    spendMap.get(r.jo_no).rows.push(r);
  });
  const spending = [...spendMap.values()].map((p) => ({
    jo_no: p.jo_no, project_name: p.project_name,
    released: sum(p.rows, (r) => r.total),
    liquidated: sum(p.rows.filter((r) => r.liquidated_amount != null), (r) => r.liquidated_amount),
    waiting: sum(p.rows.filter((r) => R.UNLIQUIDATED.includes(r.status)), (r) => r.total),
    unspent: sum(p.rows.filter((r) => Number(r.balance) > 0), (r) => r.balance),
  })).sort((a, b) => String(a.jo_no).localeCompare(String(b.jo_no), undefined, { numeric: true }));
  const byProject = group((r) => r.jo_no, (r) => `${r.jo_no || '-'} ${r.project_name || ''}`.trim());
  const byRequester = group((r) => r.requester_id, (r) => `${r.requester_name} (${ROLES[r.requester_role] || r.requester_role})`);
  const byStatus = Object.keys(R.STATUS).map((k) => ({ key: k, label: R.STATUS[k], count: rows.filter((r) => r.status === k).length, amount: sum(rows.filter((r) => r.status === k), (r) => r.total) })).filter((s) => s.count);
  if (req.query.format === 'csv') {
    const lines = [['Ref No.', 'Type', 'JO No.', 'Project name', 'Requester', 'Role', 'Status', 'Amount', 'Amount submitted', 'Amount approved', 'Liquidated amount', 'Balance', 'Activity date', 'Submitted', 'Released', 'Liquidated']]
      .concat(rows.map((r) => [R.refNo(r), r.request_type, r.jo_no, r.project_name, r.requester_name, ROLES[r.requester_role] || r.requester_role, R.STATUS[r.status], r.total, r.liq_submitted_amount, r.liq_approved_amount, r.liquidated_amount, r.balance, r.activity_ymd || '',
        R.fmtDate(r.created_at), r.released_at ? R.fmtDate(r.released_at) : '', r.liquidated_at ? R.fmtDate(r.liquidated_at) : '']));
    res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="ba-portal-report.csv"', 'Cache-Control': 'no-store' });
    return res.send('\ufeff' + lines.map((l) => l.map(csvCell).join(',')).join('\r\n'));
  }
  res.render('reports', { range, aging, spending, WARN_DAY: R.WARN_DAY, AG_GROUPS: R.AG_GROUPS, byProject, byRequester, byStatus, total: { count: rows.length, released: sum(rows.filter((r) => R.DONE.includes(r.status)), (r) => r.total), unliquidated: sum(rows.filter((r) => R.UNLIQUIDATED.includes(r.status)), (r) => r.total) }, limited: rows.length >= 500 });
}));

// ---------- Notifications (the bell) ----------
router.get('/notifications', requireLogin, wrap(async (req, res) => {
  const [rows] = await pool.query('SELECT id, request_id, message, is_read, created_at FROM notifications WHERE user_id = ? ORDER BY id DESC LIMIT 100', [req.user.id]);
  res.render('notifications', { rows, todo: res.locals.todoItems || [] });
}));
// The bell asks this every few seconds, so the count updates without refreshing the page.
router.get('/notifications/count',
  (req, res, next) => (req.session.userId ? next() : res.status(401).json({ count: 0 })),
  requireLogin,
  (req, res) => { res.set('Cache-Control', 'no-store'); res.json({ count: res.locals.currentUser.unread }); });
// Opening a notification marks it read and goes to its request.
router.get('/notifications/:id/open', requireLogin, wrap(async (req, res) => {
  const id = idOf(req);
  const [[n]] = id ? await pool.query('SELECT id, request_id FROM notifications WHERE id = ? AND user_id = ?', [id, req.user.id]) : [[null]];
  if (!n) return res.redirect('/notifications');
  await pool.query('UPDATE notifications SET is_read = 1 WHERE id = ?', [n.id]);
  res.redirect(n.request_id ? `/requests/${n.request_id}` : '/notifications');
}));
router.post('/notifications/read-all', requireLogin, wrap(async (req, res) => {
  await pool.query('UPDATE notifications SET is_read = 1 WHERE user_id = ? AND is_read = 0', [req.user.id]);
  req.flash('success', 'All notifications marked as read.');
  res.redirect('/notifications');
}));

// ---------- Files: attachments and old payment photos (only people who may view the request) ----------
router.get('/files/:name', requireLogin, wrap(async (req, res) => {
  const name = req.params.name;
  if (!R.FILE_NAME_RE.test(name)) return notFound(res);
  const [rows] = await pool.query(
    `SELECT r.requester_id, r.approver_id, r.ae_reviewer_id, NULL AS original_name FROM request_items i JOIN requests r ON r.id = i.request_id WHERE i.photo_file = ?
     UNION ALL
     SELECT r.requester_id, r.approver_id, r.ae_reviewer_id, a.original_name FROM request_attachments a JOIN requests r ON r.id = a.request_id WHERE a.stored_name = ?
     UNION ALL
     SELECT r.requester_id, r.approver_id, r.ae_reviewer_id, l.original_name FROM liquidation_receipts l JOIN requests r ON r.id = l.request_id WHERE l.stored_name = ? LIMIT 1`, [name, name, name]);
  if (!rows[0] || !R.canView(req.user, rows[0])) return notFound(res);
  res.set({ 'Cache-Control': 'private, max-age=3600', 'X-Content-Type-Options': 'nosniff' });
  if (/\.(xlsx|xls)$/.test(name)) res.attachment(rows[0].original_name || name);     // Excel: download, don't open in the browser
  res.sendFile(name, { root: up.UPLOAD_DIR }, (err) => { if (err && !res.headersSent) notFound(res); });
}));

module.exports = router;
