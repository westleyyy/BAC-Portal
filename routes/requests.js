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

const LIST_SQL = `SELECT r.id, r.ref_no, r.request_type, r.jo_no, r.project_name, r.requester_id, r.approver_id, r.purpose, r.total, r.status, r.return_remarks, r.liquidated_amount, r.balance, r.created_at,
  u.full_name AS requester_name, u.role AS requester_role, u.email AS requester_email, u.ag_no AS requester_ag,
  a.full_name AS approver_name, a.role AS approver_role, a.email AS approver_email,
  (SELECT MAX(h.created_at) FROM request_history h WHERE h.request_id = r.id AND h.action = 'RELEASED') AS released_at
  FROM requests r JOIN users u ON u.id = r.requester_id JOIN users a ON a.id = r.approver_id`;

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
// Next reference under a JO No.: JB 3000-01, JB 3000-02, ...
async function nextRef(c, jo) {
  const [[row]] = await c.query('SELECT COALESCE(MAX(ref_seq), 0) + 1 AS n FROM requests WHERE jo_no = ? FOR UPDATE', [jo]);
  return { seq: row.n, ref: R.makeRef(jo, row.n) };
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

// Account Managers and General Managers can approve. A General Manager may also approve their own request; an Account Manager may not.
// Only people of the requester's own AG group can approve: an AE of AG 3 can only send to an AM or GM of AG 3.
const approversFor = async (user) => (!user.ag ? [] : (await pool.query(
  "SELECT id, full_name, role FROM users WHERE role IN ('AM','GM') AND ag_no = ? AND email_verified = 1 AND approved = 1 AND frozen = 0 AND (id <> ? OR ? = 'GM') ORDER BY full_name", [user.ag, user.id, user.role]))[0]);
const asArray = (v) => [].concat(v === undefined ? [] : v);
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

async function renderForm(res, req, status, { mode, action, form, remarks, requestId, refLabel, attachments }) {
  res.status(status).render('request-form', {
    mode, action, form, remarks, requestId, refLabel, attachments: attachments || [],
    approvers: await approversFor(req.user), projects: await projectsFor(req.user),
    types: R.TYPES, categories: R.CATEGORIES, maxItems: R.MAX_ITEMS, blankRow: R.blankRow, maxAttachments: R.MAX_ATTACHMENTS,
  });
}
const echo = (p) => ({ type: p.type || R.TYPES[0], projectId: p.projectId, approverId: p.approverId, purpose: p.purpose, rows: p.rows.length ? p.rows : [R.blankRow()] });

// Shared by create and resubmit: validate everything, return what to save or the errors to show.
async function prepare(req, existingAtts) {
  const p = R.parseRequestForm(req.body);
  const files = up.collectAttachments(req);
  const errors = p.errors.slice();
  if (!req.user.ag) errors.push('Your account has no AG No. yet. Ask the Web Admin to assign it.');
  if (files.error) errors.push(files.error);

  const removeIds = new Set(asArray(req.body.remove_attachment).map(Number).filter(Number.isInteger));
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
    [[approver]] = await pool.query(
      "SELECT id, full_name, email FROM users WHERE id = ? AND ag_no = ? AND (id <> ? OR ? = 'GM') AND role IN ('AM','GM') AND email_verified = 1 AND approved = 1 AND frozen = 0", [p.approverId, req.user.ag || 0, req.user.id, req.user.role]);
    if (!approver) errors.push('Select a valid first-level approver from your own AG group.');
  }
  return { p, errors, project, approver, removedAtts, newAtts: files.attachments, uploaded: files.attachments.map((a) => a.file) };
}

const itemValues = (id, items) => items.map((it, i) => [id, i + 1, it.category, it.particular, it.quantity, R.toDecimal(it.unitCents), R.toDecimal(it.lineCents), it.accNo || '', it.accName, it.designation, null]);
const INSERT_ITEMS = 'INSERT INTO request_items (request_id, line_no, category, particular, quantity, unit_cost, line_total, account_no, account_name, designation, photo_file) VALUES ?';
const INSERT_ATTACHMENTS = 'INSERT INTO request_attachments (request_id, stored_name, original_name, size_bytes) VALUES ?';
const addHistory = (c, id, actor, action, remarks) => c.query('INSERT INTO request_history (request_id, actor_id, action, remarks) VALUES (?, ?, ?, ?)', [id, actor, action, remarks || null]);

// ---------- Dashboard ----------
async function dashboardRows(u) {
  const all = R.SEES_ALL.includes(u.role);
  const [rows] = await pool.query(`${LIST_SQL} ${all ? '' : 'WHERE r.requester_id = ? OR r.approver_id = ?'} ORDER BY r.id DESC LIMIT 300`, all ? [] : [u.id, u.id]);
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
  // Released budgets: the Admin sees all of them, a requester sees their own.
  const showReleased = u.role === 'ADMIN' || R.REQUESTER_ROLES.includes(u.role);
  const released = showReleased ? rows.filter((r) => R.DONE.includes(r.status) && (u.role === 'ADMIN' || r.requester_id === u.id)) : [];

  if (u.role === 'AE') {                // Account Executive: four counters, and where each request is
    return res.render('dashboard', {
      mode: 'ae', ROLES, released,
      cards: R.AE_CARDS.map((c) => ({ ...c, count: R.cardRows(c.key, rows).rows.length })),
      returnedCount: rows.filter((r) => r.status === 'RETURNED').length,
      track: rows.filter((r) => R.OPEN.includes(r.status) || r.status === 'RETURNED'),
    });
  }
  res.render('dashboard', { mode: 'staff', mine: rows.filter((r) => r.actions.length), stats: R.dashboardStats(rows), released, showReleased });
}));

// A dashboard card opens the list of the requests it counts.
router.get('/dashboard/list/:key', requireLogin, requireRole('AE', 'AM', 'GM', 'FIN', 'ADMIN'), wrap(async (req, res) => {
  const isAe = req.user.role === 'AE';
  const key = String(req.params.key);
  if ((isAe ? R.AE_CARDS : R.STAFF_CARDS).every((c) => c.key !== key)) return notFound(res);
  const { card, rows } = R.cardRows(key, await dashboardRows(req.user));
  res.render('request-list', { title: card.label, rows, ROLES, showWhere: isAe });
}));

// ---------- Requests list (All requests / My requests), with search by JO No. and project name ----------
router.get('/requests', requireLogin, requireRole('AE', 'AM', 'GM', 'FIN', 'ADMIN'), wrap(async (req, res) => {
  const u = req.user;
  const canCreate = R.REQUESTER_ROLES.includes(u.role);
  const tab = req.query.tab === 'mine' && canCreate ? 'mine' : 'all';
  const q = String(req.query.q || '').trim().slice(0, 100);
  const conds = [], params = [];
  if (tab === 'mine') { conds.push('r.requester_id = ?'); params.push(u.id); }
  else if (!R.SEES_ALL.includes(u.role)) { conds.push('(r.requester_id = ? OR r.approver_id = ?)'); params.push(u.id, u.id); }
  if (q) {
    const like = '%' + q.replace(/[\\%_]/g, (c) => '\\' + c) + '%';
    conds.push('(r.jo_no LIKE ? OR r.project_name LIKE ? OR r.ref_no LIKE ?)');
    params.push(like, like, like);
  }
  const [rows] = await pool.query(`${LIST_SQL} ${conds.length ? 'WHERE ' + conds.join(' AND ') : ''} ORDER BY r.id DESC LIMIT 300`, params);
  res.render('requests', { rows, tab, canCreate, ROLES, q });
}));

// ---------- New request ----------
router.get('/requests/new', requireLogin, asRequester, wrap(async (req, res) => {
  await renderForm(res, req, 200, {
    mode: 'new', action: '/requests',
    form: { type: R.TYPES[0], projectId: null, approverId: null, purpose: '', rows: [R.blankRow()] },
  });
}));

const filesLost = (req, errors) => { if ((req.files || []).length) errors.push('Your files were not saved because of the errors above. Please attach them again.'); };

router.post('/requests', requireLogin, asRequester, up.receive('/requests/new'), verifyCsrfBody, wrap(async (req, res) => {
  const { p, errors, project, approver, uploaded, newAtts } = await prepare(req, []);
  if (errors.length) {
    filesLost(req, errors);
    up.removeFiles(req.files);
    errors.forEach((e) => res.flashNow('error', e));
    return renderForm(res, req, 400, { mode: 'new', action: '/requests', form: echo(p) });
  }
  let saved;
  try {
    saved = await txRetry(async (c) => {
      const { seq, ref } = await nextRef(c, project.jo_no);
      const [r] = await c.query('INSERT INTO requests (request_type, jo_no, project_name, ref_seq, ref_no, requester_id, approver_id, purpose, total, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        [p.type, project.jo_no, project.project_name, seq, ref, req.user.id, approver.id, p.purpose, R.toDecimal(p.totalCents), 'PENDING_APPROVAL']);
      await c.query(INSERT_ITEMS, [itemValues(r.insertId, p.items)]);
      if (newAtts.length) await c.query(INSERT_ATTACHMENTS, [newAtts.map((a) => [r.insertId, a.file, a.original, a.size])]);
      await addHistory(c, r.insertId, req.user.id, 'SUBMITTED');
      return { id: r.insertId, ref };
    });
  } catch (e) { up.removeStored(uploaded); throw e; }
  if (approver.id !== req.user.id) notify(approver, saved.id, `Request ${saved.ref} needs your approval`,
    [`${req.user.name} submitted ${saved.ref} (${p.type}, ${project.project_name}, ${R.money(p.totalCents / 100)}) and chose you as first-level approver.`], 'mail');
  req.flash('success', `Request ${saved.ref} submitted to ${approver.full_name}.`);
  res.redirect('/dashboard');
}));

// ---------- View one request (every approve / return / release / liquidate happens here) ----------
router.get('/requests/:id', requireLogin, wrap(async (req, res) => {
  const id = idOf(req);
  const r = id && await loadRequest(id);
  if (!r || !R.canView(req.user, r)) return notFound(res);
  const [items] = await pool.query('SELECT * FROM request_items WHERE request_id = ? ORDER BY line_no', [id]);
  const [history] = await pool.query(
    'SELECT h.action, h.remarks, h.created_at, u.full_name, u.role FROM request_history h JOIN users u ON u.id = h.actor_id WHERE h.request_id = ? ORDER BY h.id', [id]);
  r.actions = R.actionsFor(req.user, r);
  const releasedBy = history.find((h) => h.action === 'RELEASED') || null;
  const liquidatedBy = [...history].reverse().find((h) => h.action === 'LIQUIDATED') || null;
  const [similar] = await pool.query(
    "SELECT id, ref_no FROM requests WHERE id <> ? AND jo_no = ? AND total = ? AND status <> 'RETURNED' AND ABS(DATEDIFF(created_at, ?)) <= 30 LIMIT 5",
    [id, r.jo_no, r.total, r.created_at]);
  res.render('request-detail', {
    similar,
    r, items, history, releasedBy, liquidatedBy, ROLES, attachments: await attachmentsOf(id),
    hasPhotos: items.some((i) => i.photo_file), canEdit: r.status === 'RETURNED' && r.requester_id === req.user.id,
  });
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
    mode: 'edit', action: `/requests/${id}/resubmit`, requestId: id, refLabel: R.refNo(r), remarks: r.return_remarks,
    attachments: await attachmentsOf(id),
    form: {
      type: r.request_type, projectId: proj ? proj.id : null, approverId: r.approver_id, purpose: r.purpose,
      rows: items.map((i) => ({ category: i.category, particular: i.particular, qty: String(i.quantity), unit_cost: String(i.unit_cost), acc_name: i.account_name, designation: i.designation })),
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
      return renderForm(res, req, 400, { mode: 'edit', action: `/requests/${id}/resubmit`, requestId: id, refLabel: R.refNo(r), remarks: r.return_remarks, form: echo(p), attachments: existingAtts });
    }
    let ref = R.refNo(r);
    try {
      await txRetry(async (c) => {
        // Same JO No.: keep the reference. A different JO No.: take the next number under the new one.
        let seqCols = '', seqVals = [];
        if (project.jo_no !== r.jo_no || !r.ref_no) {
          const n = await nextRef(c, project.jo_no);
          ref = n.ref; seqCols = ', ref_seq = ?, ref_no = ?'; seqVals = [n.seq, n.ref];
        }
        const [u] = await c.query(
          `UPDATE requests SET request_type = ?, jo_no = ?, project_name = ?${seqCols}, approver_id = ?, purpose = ?, total = ?, status = 'PENDING_APPROVAL', return_remarks = NULL WHERE id = ? AND requester_id = ? AND status = 'RETURNED'`,
          [p.type, project.jo_no, project.project_name, ...seqVals, approver.id, p.purpose, R.toDecimal(p.totalCents), id, req.user.id]);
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
    if (approver.id !== req.user.id) notify(approver, id, `Request ${ref} was resubmitted`, [`${req.user.name} corrected and resubmitted ${ref} (${R.money(p.totalCents / 100)}) for your approval.`], 'mail');
    req.flash('success', `Request ${ref} resubmitted to ${approver.full_name}.`);
    res.redirect('/dashboard');
  }));

// ---------- Approve / return / release / liquidate (buttons only on the details page) ----------
const FIRST = (u, r) => R.APPROVER_ROLES.includes(u.role) && r.approver_id === u.id && (r.requester_id !== u.id || u.role === 'GM');   // only a General Manager may approve their own request
const GENERAL_MANAGER = (u, r) => u.role === 'GM' && R.inGroup(u, r.requester_ag);      // second approval when the first approver was an Account Manager: a General Manager of the same AG group
const FINANCE = (u) => u.role === 'FIN';
const ADMIN = (u) => u.role === 'ADMIN';
const REQUESTER = (u, r) => r.requester_id === u.id;
const STEPS = {
  approve: [
    { from: 'PENDING_APPROVAL', to: (u) => R.afterFirstLevel(u.role), log: 'APPROVED', who: FIRST },      // AM -> General Manager next; GM -> Finance next
    { from: 'PENDING_GM', to: 'PENDING_FINANCE', log: 'GM_APPROVED', who: GENERAL_MANAGER },
    { from: 'PENDING_FINANCE', to: 'PENDING_RELEASE', log: 'FINANCE_APPROVED', who: FINANCE },
  ],
  return: [
    { from: 'PENDING_APPROVAL', to: 'RETURNED', log: 'RETURNED', who: FIRST },
    { from: 'PENDING_GM', to: 'RETURNED', log: 'RETURNED', who: GENERAL_MANAGER },
    { from: 'PENDING_FINANCE', to: 'RETURNED', log: 'RETURNED', who: FINANCE },
  ],
  release: [{ from: 'PENDING_RELEASE', to: 'RELEASED', log: 'RELEASED', who: ADMIN }],
  // Finance enters the liquidated amount. Balance = released budget - liquidated amount:
  //   zero -> Liquidated (done); negative (overspent) -> Admin pays the extra; positive (unspent) -> the requester returns it.
  liquidate: [{ from: 'RELEASED', to: (u, r, ctx) => R.settleStatus(ctx.balanceCents), log: 'LIQUIDATED', who: FINANCE }],     // only after the Admin released the budget
  topup: [{ from: 'PENDING_TOPUP', to: 'PENDING_RECEIPT', log: 'TOPUP_RELEASED', who: ADMIN }],                   // Finance -> Admin -> Requester
  receive: [{ from: 'PENDING_RECEIPT', to: 'LIQUIDATED', log: 'RECEIPT_CONFIRMED', who: REQUESTER }],              // the requester confirms: done
  giveback: [{ from: 'PENDING_RETURN', to: 'PENDING_CONFIRM', log: 'BALANCE_RETURNED', who: REQUESTER }],          // Finance -> Requester -> Finance
  confirm: [{ from: 'PENDING_CONFIRM', to: 'LIQUIDATED', log: 'BALANCE_CONFIRMED', who: FINANCE }],                // Finance confirms: done
};

const step = (name) => wrap(async (req, res) => {
  const id = idOf(req);
  const r = id && await loadRequest(id);
  if (!r || !R.canView(req.user, r)) return notFound(res);
  const back = `/requests/${id}`;
  const t = STEPS[name].find((s) => s.from === r.status);
  if (!t || !t.who(req.user, r)) { req.flash('error', 'That action is not available on this request right now.'); return res.redirect(back); }

  // Liquidating: Finance enters the amount actually spent; the balance decides what happens next.
  const ctx = {};
  let liqCents = null;
  if (name === 'liquidate') {
    liqCents = R.toCents(req.body.liquidated_amount);
    if (liqCents === null) { req.flash('error', 'Enter the liquidated amount (what was actually spent), for example 1,250.50.'); return res.redirect(`${back}#return`); }
    ctx.balanceCents = Math.round(Number(r.total) * 100) - liqCents;
  }
  const to = typeof t.to === 'function' ? t.to(req.user, r, ctx) : t.to;
  const remarks = String(req.body.remarks || '').replace(/\r\n/g, '\n').trim() || null;
  if (name === 'return' && (!remarks || remarks.length < 3 || remarks.length > 500)) { req.flash('error', 'Write the reason for returning it (3 to 500 characters).'); return res.redirect(`${back}#return`); }
  if (name === 'liquidate' && remarks && remarks.length > 500) { req.flash('error', 'Remarks are too long (500 characters max).'); return res.redirect(`${back}#return`); }
  const balText = (cents) => (cents === 0 ? 'No balance.' : cents < 0 ? `Overspent by ${R.money(-cents / 100)}: the Admin releases the additional amount to the requester.` : `Unspent ${R.money(cents / 100)}: the requester returns it to Finance.`);
  const summary = name === 'liquidate'
    ? `Liquidated ${R.money(liqCents / 100)} of ${R.money(r.total)} released. ${balText(ctx.balanceCents)}${remarks ? ' Remarks: ' + remarks : ''}` : null;
  try {
    await tx(async (c) => {
      const liq = name === 'liquidate';
      const [u] = await c.query(`UPDATE requests SET status = ?, return_remarks = ?${liq ? ', liquidated_amount = ?, balance = ?' : ''} WHERE id = ? AND status = ?`,
        [to, name === 'return' ? remarks : null, ...(liq ? [R.toDecimal(liqCents), R.toDecimal(ctx.balanceCents)] : []), id, t.from]);
      if (u.affectedRows !== 1) throw new Stale();       // someone else acted first; also stops a double click
      await addHistory(c, id, req.user.id, t.log, name === 'return' ? remarks : liq ? summary : null);
    });
  } catch (e) {
    if (e instanceof Stale) { req.flash('error', 'This request was already updated by someone else.'); return res.redirect(back); }
    throw e;
  }

  const ref = R.refNo(r), amount = R.money(r.total);
  const requester = { id: r.requester_id, email: r.requester_email };
  if (to === 'PENDING_GM') notify(await usersOf('GM', r.requester_ag), id, `Request ${ref} needs General Manager approval`, [`${ref} (${amount}) was approved by ${req.user.name} (Account Manager) and now needs a General Manager's approval.`], 'mail');
  else if (to === 'PENDING_FINANCE') notify(await usersOf('FIN'), id, `Request ${ref} is ready for Finance review`, [`${ref} (${amount}) was approved by ${req.user.name}.`], 'mail');
  else if (to === 'PENDING_RELEASE') notify(await usersOf('ADMIN'), id, `Request ${ref} is ready for budget release`, [`${ref} (${amount}) was approved by Finance.`], 'mail');
  else if (to === 'RELEASED') {
    notify(requester, id, `Budget released for ${ref}`, [`The budget for ${ref} (${amount}) has been released.`]);
    notify(await usersOf('FIN'), id, `Budget released for ${ref}: ready to liquidate`, [`The Admin released ${ref} (${amount}). You can liquidate it from its details page.`], 'mail');
  } else if (to === 'PENDING_TOPUP') {
    const extra = R.money(-ctx.balanceCents / 100);
    notify(await usersOf('ADMIN'), id, `Request ${ref} needs an additional release of ${extra}`, [`Finance liquidated ${ref}: the requester spent ${extra} more than the ${amount} released.`, 'Release the additional amount from its details page.'], 'mail');
    notify(requester, id, `${ref} was liquidated: you spent ${extra} more than released, the Admin will release it`, [`Finance liquidated ${ref}. You spent ${extra} more than the ${amount} released.`, 'The Admin will release the additional amount, then you confirm receiving it.']);
  } else if (to === 'PENDING_RECEIPT') {
    notify(requester, id, `Additional amount released for ${ref}: confirm you received it`, [`The Admin released the additional amount for ${ref}.`, 'Open the request and confirm that you received it.'], 'mail');
  } else if (to === 'PENDING_RETURN') {
    const left = R.money(ctx.balanceCents / 100);
    notify(requester, id, `Return ${left} unspent for ${ref}`, [`Finance liquidated ${ref}: ${left} of the ${amount} released was not spent.`, 'Return it to Finance, then confirm in the portal.'], 'mail');
  } else if (to === 'PENDING_CONFIRM') {
    notify(await usersOf('FIN'), id, `Confirm the returned balance of ${ref}`, [`${req.user.name} says the unspent balance of ${ref} was returned.`, 'Confirm in the portal once you received it.'], 'mail');
  } else if (to === 'LIQUIDATED') {
    if (name === 'liquidate') notify(requester, id, `Request ${ref} was liquidated`, [`Finance liquidated ${ref} (${amount}). No balance is left.`].concat(remarks ? [`Remarks: ${remarks}`] : []));
    else if (name === 'confirm') notify(requester, id, `${ref} is settled: Finance confirmed the returned balance`, [`Finance confirmed receiving the returned balance of ${ref}. It is now liquidated.`]);
    else notify(await usersOf('FIN'), id, `${ref} is settled: the requester confirmed receiving the additional amount`, [`${req.user.name} confirmed receiving the additional amount of ${ref}. It is now liquidated.`], 'app');
  } else notify(requester, id, `Request ${ref} was returned`, [`${req.user.name} returned ${ref}.`, `Reason: ${remarks}`, 'Edit it and resubmit from the portal.'], 'mail');

  if (name === 'approve' && r.requester_id !== req.user.id) {      // tell the requester how far it got (bell only, no e-mail)
    const next = to === 'PENDING_GM' ? 'now with a General Manager' : to === 'PENDING_FINANCE' ? 'now with Finance' : 'now with the Admin to release the budget';
    notify(requester, id, `${ref} was approved by ${req.user.name} (${ROLES[req.user.role]}): ${next}`, [], 'app');
  }

  const done = { return: `${ref} returned to ${r.requester_name}.`, release: `Budget released for ${ref}.`, liquidate: to === 'LIQUIDATED' ? `${ref} liquidated.` : `${ref} liquidated. The balance is now being settled.`, approve: `${ref} approved.`,
    topup: `Additional amount released for ${ref}.`, receive: `${ref} is settled.`, giveback: `${ref}: balance marked as returned. Finance will confirm it.`, confirm: `${ref} is settled.` };
  req.flash('success', done[name]);
  res.redirect(back);
});

router.post('/requests/:id/approve', requireLogin, step('approve'));
router.post('/requests/:id/return', requireLogin, step('return'));
router.post('/requests/:id/release', requireLogin, step('release'));
router.post('/requests/:id/liquidate', requireLogin, step('liquidate'));
router.post('/requests/:id/topup', requireLogin, step('topup'));
router.post('/requests/:id/receive', requireLogin, step('receive'));
router.post('/requests/:id/giveback', requireLogin, step('giveback'));
router.post('/requests/:id/confirm', requireLogin, step('confirm'));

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
    `SELECT r.requester_id, r.approver_id FROM request_items i JOIN requests r ON r.id = i.request_id WHERE i.photo_file = ?
     UNION ALL
     SELECT r.requester_id, r.approver_id FROM request_attachments a JOIN requests r ON r.id = a.request_id WHERE a.stored_name = ? LIMIT 1`, [name, name]);
  if (!rows[0] || !R.canView(req.user, rows[0])) return notFound(res);
  res.set({ 'Cache-Control': 'private, max-age=3600', 'X-Content-Type-Options': 'nosniff' });
  res.sendFile(name, { root: up.UPLOAD_DIR }, (err) => { if (err && !res.headersSent) notFound(res); });
}));

module.exports = router;
