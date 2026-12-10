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

const LIST_SQL = `SELECT r.id, r.request_type, r.jo_no, r.requester_id, r.approver_id, r.purpose, r.total, r.status, r.return_remarks, r.created_at,
  u.full_name AS requester_name, u.role AS requester_role, u.email AS requester_email,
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

// ---------- e-mail notices (never block or fail the request) ----------
const emailsOf = async (role) => (await pool.query("SELECT email FROM users WHERE role = ? AND email_verified = 1 AND approved = 1 AND frozen = 0", [role]))[0].map((u) => u.email);
function notify(recipients, subject, lines) {
  const link = process.env.APP_URL ? `\n\nOpen it: ${process.env.APP_URL.replace(/\/$/, '')}/dashboard` : '\n\nOpen the portal to review it.';
  [].concat(recipients).filter(Boolean).forEach((to) =>
    sendNotice(to, subject, lines.join('\n') + link).catch((e) => console.error('Notice failed:', e.code || '', String(e.message).split('\n')[0])));
}

// Account Managers and General Managers can approve. A General Manager may also approve their own request; an Account Manager may not.
const approversFor = async (user) => (await pool.query(
  "SELECT id, full_name, role FROM users WHERE role IN ('AM','GM') AND email_verified = 1 AND approved = 1 AND frozen = 0 AND (id <> ? OR ? = 'GM') ORDER BY full_name", [user.id, user.role]))[0];
const asArray = (v) => [].concat(v === undefined ? [] : v);
const attachmentsOf = async (id) => (await pool.query('SELECT id, stored_name, original_name, size_bytes FROM request_attachments WHERE request_id = ? ORDER BY id', [id]))[0];

function renderForm(res, status, { mode, action, form, approvers, remarks, requestId, attachments }) {
  res.status(status).render('request-form', {
    mode, action, form, approvers, remarks, requestId, attachments: attachments || [],
    types: R.TYPES, categories: R.CATEGORIES, maxItems: R.MAX_ITEMS, blankRow: R.blankRow,
  });
}
const echo = (p) => ({ type: p.type || R.TYPES[0], jo: p.jo, approverId: p.approverId, purpose: p.purpose, rows: p.rows.length ? p.rows : [R.blankRow()] });

// Shared by create and resubmit: validate everything, return what to save or the errors to show.
async function prepare(req, keepable, existingAtts) {
  const p = R.parseRequestForm(req.body);
  const photos = up.collectPhotos(req);
  const errors = p.errors.slice();
  if (photos.error) errors.push(photos.error);

  const removeIds = new Set(asArray(req.body.remove_attachment).map(Number).filter(Number.isInteger));
  const removedAtts = (existingAtts || []).filter((a) => removeIds.has(a.id));
  const keptCount = (existingAtts || []).length - removedAtts.length;
  if (keptCount + photos.attachments.length > R.MAX_ATTACHMENTS) errors.push(`You can attach up to ${R.MAX_ATTACHMENTS} files in total.`);

  let approver = null;
  if (p.approverId) {
    [[approver]] = await pool.query(
      "SELECT id, full_name, email FROM users WHERE id = ? AND (id <> ? OR ? = 'GM') AND role IN ('AM','GM') AND email_verified = 1 AND approved = 1 AND frozen = 0", [p.approverId, req.user.id, req.user.role]);
    if (!approver) errors.push('Select a valid first-level approver.');
  }
  const used = [];
  p.items.forEach((it, i) => {
    const keep = keepable && keepable.has(p.rows[i].photo_keep) ? p.rows[i].photo_keep : null;
    it.photo = photos.byIndex[i] || keep;
    if (it.photo) used.push(it.photo);
  });
  // photos sent for items that do not exist (tampered form) are not kept
  up.removeStored(Object.keys(photos.byIndex).filter((k) => Number(k) >= p.rows.length).map((k) => photos.byIndex[k]));
  return { p, errors, approver, used, removedAtts, newAtts: photos.attachments, uploaded: Object.values(photos.byIndex).concat(photos.attachments.map((a) => a.file)) };
}

const itemValues = (id, items) => items.map((it, i) => [id, i + 1, it.category, it.particular, it.quantity, R.toDecimal(it.unitCents), R.toDecimal(it.lineCents), it.accNo, it.accName, it.designation, it.photo || null]);
const INSERT_ITEMS = 'INSERT INTO request_items (request_id, line_no, category, particular, quantity, unit_cost, line_total, account_no, account_name, designation, photo_file) VALUES ?';
const INSERT_ATTACHMENTS = 'INSERT INTO request_attachments (request_id, stored_name, original_name, size_bytes) VALUES ?';
const addHistory = (c, id, actor, action, remarks) => c.query('INSERT INTO request_history (request_id, actor_id, action, remarks) VALUES (?, ?, ?, ?)', [id, actor, action, remarks || null]);

// ---------- Dashboard ----------
router.get('/dashboard', requireLogin, wrap(async (req, res) => {
  const u = req.user;
  if (u.role === 'WEBADMIN') {          // Web Admin manages accounts only and sees no requests
    const [[c]] = await pool.query('SELECT COUNT(*) AS n FROM users WHERE email_verified = 1 AND approved = 0');
    return res.render('dashboard', { mode: 'webadmin', pendingUsers: c.n });
  }
  const all = R.SEES_ALL.includes(u.role);
  const [rows] = await pool.query(`${LIST_SQL} ${all ? '' : 'WHERE r.requester_id = ? OR r.approver_id = ?'} ORDER BY r.id DESC LIMIT 300`, all ? [] : [u.id, u.id]);
  rows.forEach((r) => { r.actions = R.actionsFor(u, r); });
  // Released budgets: the Admin sees all of them, a requester sees their own. Each has a View button (details, history, attachments).
  const showReleased = u.role === 'ADMIN' || R.REQUESTER_ROLES.includes(u.role);
  const released = showReleased ? rows.filter((r) => r.status === 'RELEASED' && (u.role === 'ADMIN' || r.requester_id === u.id)) : [];

  if (u.role === 'AE') {                // Account Executive: how many are pending, and where each one is
    const stages = R.stageCounts(rows);
    return res.render('dashboard', {
      mode: 'ae', stages, ROLES, released,
      pendingTotal: stages.reduce((a, s) => a + s.count, 0),
      returnedCount: rows.filter((r) => r.status === 'RETURNED').length,
      track: rows.filter((r) => R.PENDING.includes(r.status) || r.status === 'RETURNED'),
    });
  }
  res.render('dashboard', { mode: 'staff', mine: rows.filter((r) => r.actions.length), stats: R.dashboardStats(rows), released, showReleased });
}));

// ---------- Requests list (All requests / My requests) ----------
router.get('/requests', requireLogin, requireRole('AE', 'AM', 'GM', 'FIN', 'ADMIN'), wrap(async (req, res) => {
  const u = req.user;
  const canCreate = R.REQUESTER_ROLES.includes(u.role);
  const tab = req.query.tab === 'mine' && canCreate ? 'mine' : 'all';
  let where = '', params = [];
  if (tab === 'mine') { where = 'WHERE r.requester_id = ?'; params = [u.id]; }
  else if (!R.SEES_ALL.includes(u.role)) { where = 'WHERE r.requester_id = ? OR r.approver_id = ?'; params = [u.id, u.id]; }
  const [rows] = await pool.query(`${LIST_SQL} ${where} ORDER BY r.id DESC LIMIT 300`, params);
  res.render('requests', { rows, tab, canCreate, ROLES });
}));

// ---------- New request ----------
router.get('/requests/new', requireLogin, asRequester, wrap(async (req, res) => {
  renderForm(res, 200, {
    mode: 'new', action: '/requests', approvers: await approversFor(req.user),
    form: { type: R.TYPES[0], jo: '', approverId: null, purpose: '', rows: [R.blankRow()] },
  });
}));

router.post('/requests', requireLogin, asRequester, up.receive('/requests/new'), verifyCsrfBody, wrap(async (req, res) => {
  const { p, errors, approver, uploaded, newAtts } = await prepare(req, null, []);
  if (errors.length) {
    if ((req.files || []).length) errors.push('Your files were not saved because of the errors above. Please attach them again.');
    up.removeFiles(req.files);
    errors.forEach((e) => res.flashNow('error', e));
    return renderForm(res, 400, { mode: 'new', action: '/requests', form: echo(p), approvers: await approversFor(req.user) });
  }
  let id;
  try {
    id = await tx(async (c) => {
      const [r] = await c.query('INSERT INTO requests (request_type, jo_no, requester_id, approver_id, purpose, total, status) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [p.type, p.jo, req.user.id, approver.id, p.purpose, R.toDecimal(p.totalCents), 'PENDING_APPROVAL']);
      await c.query(INSERT_ITEMS, [itemValues(r.insertId, p.items)]);
      if (newAtts.length) await c.query(INSERT_ATTACHMENTS, [newAtts.map((a) => [r.insertId, a.file, a.original, a.size])]);
      await addHistory(c, r.insertId, req.user.id, 'SUBMITTED');
      return r.insertId;
    });
  } catch (e) { up.removeStored(uploaded); throw e; }
  if (approver.id !== req.user.id) notify(approver.email, `Request ${R.refNo(id)} needs your approval`,
    [`${req.user.name} submitted ${R.refNo(id)} (${p.type}, ${R.money(p.totalCents / 100)}) and chose you as first-level approver.`]);
  req.flash('success', `Request ${R.refNo(id)} submitted to ${approver.full_name}.`);
  res.redirect('/dashboard');
}));

// ---------- View one request ----------
router.get('/requests/:id', requireLogin, wrap(async (req, res) => {
  const id = idOf(req);
  const r = id && await loadRequest(id);
  if (!r || !R.canView(req.user, r)) return notFound(res);
  const [items] = await pool.query('SELECT * FROM request_items WHERE request_id = ? ORDER BY line_no', [id]);
  const [history] = await pool.query(
    'SELECT h.action, h.remarks, h.created_at, u.full_name, u.role FROM request_history h JOIN users u ON u.id = h.actor_id WHERE h.request_id = ? ORDER BY h.id', [id]);
  r.actions = R.actionsFor(req.user, r);
  const releasedBy = history.find((h) => h.action === 'RELEASED') || null;
  res.render('request-detail', { r, items, history, releasedBy, ROLES, attachments: await attachmentsOf(id), canEdit: r.status === 'RETURNED' && r.requester_id === req.user.id });
}));

// ---------- Edit a returned request and resubmit ----------
router.get('/requests/:id/edit', requireLogin, asRequester, wrap(async (req, res) => {
  const id = idOf(req);
  const r = id && await loadRequest(id);
  if (!r || r.requester_id !== req.user.id) return notFound(res);
  if (r.status !== 'RETURNED') { req.flash('error', 'Only a returned request can be edited.'); return res.redirect(`/requests/${id}`); }
  const [items] = await pool.query('SELECT * FROM request_items WHERE request_id = ? ORDER BY line_no', [id]);
  renderForm(res, 200, {
    mode: 'edit', action: `/requests/${id}/resubmit`, requestId: id, remarks: r.return_remarks, approvers: await approversFor(req.user),
    attachments: await attachmentsOf(id),
    form: {
      type: r.request_type, jo: r.jo_no, approverId: r.approver_id, purpose: r.purpose,
      rows: items.map((i) => ({ category: i.category, particular: i.particular, qty: String(i.quantity), unit_cost: String(i.unit_cost), acc_no: i.account_no, acc_name: i.account_name, designation: i.designation, photo_keep: i.photo_file || '' })),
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
    const oldPhotos = new Set(old.map((o) => o.photo_file));
    const existingAtts = await attachmentsOf(id);
    const { p, errors, approver, used, uploaded, newAtts, removedAtts } = await prepare(req, oldPhotos, existingAtts);
    if (errors.length) {
      if ((req.files || []).length) errors.push('Your files were not saved because of the errors above. Please attach them again.');
      up.removeFiles(req.files);
      errors.forEach((e) => res.flashNow('error', e));
      return renderForm(res, 400, { mode: 'edit', action: `/requests/${id}/resubmit`, requestId: id, remarks: r.return_remarks, form: echo(p), approvers: await approversFor(req.user), attachments: existingAtts });
    }
    try {
      await tx(async (c) => {
        const [u] = await c.query(
          "UPDATE requests SET request_type = ?, jo_no = ?, approver_id = ?, purpose = ?, total = ?, status = 'PENDING_APPROVAL', return_remarks = NULL WHERE id = ? AND requester_id = ? AND status = 'RETURNED'",
          [p.type, p.jo, approver.id, p.purpose, R.toDecimal(p.totalCents), id, req.user.id]);
        if (u.affectedRows !== 1) throw new Stale();
        await c.query('DELETE FROM request_items WHERE request_id = ?', [id]);
        await c.query(INSERT_ITEMS, [itemValues(id, p.items)]);
        if (removedAtts.length) await c.query('DELETE FROM request_attachments WHERE request_id = ? AND id IN (?)', [id, removedAtts.map((a) => a.id)]);
        if (newAtts.length) await c.query(INSERT_ATTACHMENTS, [newAtts.map((a) => [id, a.file, a.original, a.size])]);
        await addHistory(c, id, req.user.id, 'RESUBMITTED');
      });
    } catch (e) {
      up.removeStored(uploaded);
      if (e instanceof Stale) { req.flash('error', 'This request changed in the meantime. Please review it again.'); return res.redirect(`/requests/${id}`); }
      throw e;
    }
    up.removeStored([...oldPhotos].filter((n) => !used.includes(n)).concat(removedAtts.map((a) => a.stored_name)));     // photos and attachments that were replaced or removed
    if (approver.id !== req.user.id) notify(approver.email, `Request ${R.refNo(id)} was resubmitted`, [`${req.user.name} corrected and resubmitted ${R.refNo(id)} (${R.money(p.totalCents / 100)}) for your approval.`]);
    req.flash('success', `Request ${R.refNo(id)} resubmitted to ${approver.full_name}.`);
    res.redirect('/dashboard');
  }));

// ---------- Approve / return / release ----------
const FIRST = (u, r) => R.APPROVER_ROLES.includes(u.role) && r.approver_id === u.id && (r.requester_id !== u.id || u.role === 'GM');   // only a General Manager may approve their own request
const GENERAL_MANAGER = (u) => u.role === 'GM';      // second approval when the first approver was an Account Manager
const FINANCE = (u) => u.role === 'FIN';
const ADMIN = (u) => u.role === 'ADMIN';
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
};

const step = (name) => wrap(async (req, res) => {
  const id = idOf(req);
  const r = id && await loadRequest(id);
  if (!r || !R.canView(req.user, r)) return notFound(res);
  const back = `/requests/${id}`;
  const t = STEPS[name].find((s) => s.from === r.status);
  if (!t || !t.who(req.user, r)) { req.flash('error', 'That action is not available on this request right now.'); return res.redirect(back); }

  const to = typeof t.to === 'function' ? t.to(req.user, r) : t.to;
  let remarks = null;
  if (name === 'return') {
    remarks = String(req.body.remarks || '').replace(/\r\n/g, '\n').trim();
    if (remarks.length < 3 || remarks.length > 500) { req.flash('error', 'Write the reason for returning it (3 to 500 characters).'); return res.redirect(`${back}#return`); }
  }
  try {
    await tx(async (c) => {
      const [u] = await c.query('UPDATE requests SET status = ?, return_remarks = ? WHERE id = ? AND status = ?', [to, remarks, id, t.from]);
      if (u.affectedRows !== 1) throw new Stale();       // someone else acted first; also stops a double click
      await addHistory(c, id, req.user.id, t.log, remarks);
    });
  } catch (e) {
    if (e instanceof Stale) { req.flash('error', 'This request was already updated by someone else.'); return res.redirect(back); }
    throw e;
  }

  const ref = R.refNo(id), amount = R.money(r.total);
  if (to === 'PENDING_GM') notify(await emailsOf('GM'), `Request ${ref} needs General Manager approval`, [`${ref} (${amount}) was approved by ${req.user.name} (Account Manager) and now needs a General Manager's approval.`]);
  else if (to === 'PENDING_FINANCE') notify(await emailsOf('FIN'), `Request ${ref} is ready for Finance review`, [`${ref} (${amount}) was approved by ${req.user.name}.`]);
  else if (to === 'PENDING_RELEASE') notify(await emailsOf('ADMIN'), `Request ${ref} is ready for budget release`, [`${ref} (${amount}) was approved by Finance.`]);
  else if (to === 'RELEASED') notify(r.requester_email, `Budget released for ${ref}`, [`The budget for ${ref} (${amount}) has been released.`]);
  else notify(r.requester_email, `Request ${ref} was returned`, [`${req.user.name} returned ${ref}.`, `Reason: ${remarks}`, 'Edit it and resubmit from the portal.']);

  req.flash('success', name === 'return' ? `${ref} returned to ${r.requester_name}.` : name === 'release' ? `Budget released for ${ref}.` : `${ref} approved.`);
  res.redirect(req.body.from === 'detail' ? back : '/dashboard');
});

router.post('/requests/:id/approve', requireLogin, step('approve'));
router.post('/requests/:id/return', requireLogin, step('return'));
router.post('/requests/:id/release', requireLogin, step('release'));

// ---------- Payment photos (only people who may view the request) ----------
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
