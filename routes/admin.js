const express = require('express');
const pool = require('../config/db');
const { ROLES, ROLE_KEYS } = require('../lib/roles');
const { AG_GROUPS, DONE, normalizeJo, budgetBalance } = require('../lib/requests');
const { wrap, requireLogin, requireRole } = require('../middleware/security');

const router = express.Router();
router.use(requireLogin, requireRole('WEBADMIN'));

const userId = (req) => { const n = Number(req.params.id); return Number.isInteger(n) && n > 0 ? n : null; };

router.get('/users', wrap(async (req, res) => {
  const [users] = await pool.query(
    `SELECT u.id, u.full_name, u.username, u.email, u.role, u.ag_no, u.email_verified, u.approved, u.frozen, u.created_at,
       ((SELECT COUNT(*) FROM requests r WHERE r.requester_id = u.id OR r.approver_id = u.id OR r.ae_reviewer_id = u.id OR r.liquidator_id = u.id)
        + (SELECT COUNT(*) FROM request_history h WHERE h.actor_id = u.id)) AS activity
     FROM users u ORDER BY u.created_at DESC`);
  res.render('admin-users', { users, ROLES, AG_GROUPS });
}));

// AG No. (account group 3 to 6). An Account Executive only sees the projects of their group.
router.post('/users/:id/ag', wrap(async (req, res) => {
  const id = userId(req);
  const ag = req.body.ag_no === '' ? null : Number(req.body.ag_no);
  if (!id || (ag !== null && !AG_GROUPS.includes(ag))) { req.flash('error', 'Choose AG 3, 4, 5 or 6.'); return res.redirect('/admin/users'); }
  const [r] = await pool.query('UPDATE users SET ag_no = ? WHERE id = ?', [ag, id]);
  req.flash(r.affectedRows ? 'success' : 'error', r.affectedRows ? (ag ? `AG No. set to ${ag}.` : 'AG No. removed.') : 'Unknown user.');
  res.redirect('/admin/users');
}));

// ---------- Projects: JO No., project name, AG No. ----------
const DONE_SQL = "'" + DONE.join("','") + "'";
// Projects list, with a search bar (JO No., project name) like the Requests page.
// Budget Balance = Total Budget Amount - what the JO's requests use: the released amount from the moment a budget is released,
// replaced by the approved amount spent once the liquidation is approved (an under-spend adds back, an over-spend takes more).
router.get('/projects', wrap(async (req, res) => {
  const q = String(req.query.q || '').trim().slice(0, 100);
  const like = '%' + q.replace(/[\\%_]/g, (c) => '\\' + c) + '%';
  const [projects] = await pool.query(
    `SELECT p.id, p.jo_no, p.project_name, p.ag_no, p.total_budget,
       (SELECT COUNT(*) FROM requests r WHERE r.jo_no = p.jo_no) AS used,
       (SELECT COALESCE(SUM(CASE WHEN r.liq_approved_amount IS NOT NULL THEN r.liq_approved_amount WHEN r.status IN (${DONE_SQL}) THEN r.total ELSE 0 END), 0)
          FROM requests r WHERE r.jo_no = p.jo_no) AS spent
     FROM projects p ${q ? 'WHERE p.jo_no LIKE ? OR p.project_name LIKE ?' : ''} ORDER BY p.ag_no, p.jo_no`, q ? [like, like] : []);
  projects.forEach((p) => { p.balance = budgetBalance(p.total_budget, p.spent); });
  const [renames] = await pool.query('SELECT h.old_jo, h.new_jo, h.created_at, u.full_name FROM jo_history h JOIN users u ON u.id = h.actor_id ORDER BY h.id DESC LIMIT 50');
  res.render('admin-projects', { projects, renames, AG_GROUPS, q });
}));
// Add a JO No. on its own page, opened from the Projects list (like New request).
router.get('/projects/new', (req, res) => res.render('admin-project-new', { AG_GROUPS }));

// Checks the form. The Web Admin picks the AG No. (it is not taken from the JO No.).
function readProject(body, needJo) {
  const errors = [];
  const jo = needJo ? normalizeJo(body.jo_no) : null;
  if (needJo && !jo) errors.push('Enter a JO No. with numbers and hyphens only, for example 3000 or 2026-3001.');
  const name = String(body.project_name || '').trim().replace(/\s+/g, ' ');
  if (!name || name.length > 150) errors.push('Enter a project name (150 characters max).');
  let ag = body.ag_no === '' || body.ag_no === undefined ? null : Number(body.ag_no);
  if (!AG_GROUPS.includes(ag)) { errors.push('Choose an AG No. (3, 4, 5 or 6).'); ag = null; }
  // Total Budget Amount: optional (blank = not set yet). Only shown; nothing is blocked when the balance runs out.
  const rawBudget = String(body.total_budget == null ? '' : body.total_budget).trim();
  let budget = null;
  if (rawBudget) {
    const plain = rawBudget.replace(/,/g, '');
    if (!/^\d{1,12}(\.\d{1,2})?$/.test(plain)) errors.push('Enter the Total Budget Amount as a plain amount, for example 20,000.00.');
    else budget = Number(plain).toFixed(2);
  }
  return { errors, jo, name, ag, budget };
}

router.post('/projects', wrap(async (req, res) => {
  const { errors, jo, name, ag, budget } = readProject(req.body, true);
  if (errors.length) { errors.forEach((e) => req.flash('error', e)); return res.redirect('/admin/projects/new'); }
  try {
    await pool.query('INSERT INTO projects (jo_no, project_name, ag_no, total_budget) VALUES (?, ?, ?, ?)', [jo, name, ag, budget]);
  } catch (e) {
    if (e.code === 'ER_DUP_ENTRY') { req.flash('error', `${jo} is already in the list.`); return res.redirect('/admin/projects/new'); }
    throw e;
  }
  req.flash('success', `${jo} added to AG ${ag}.`);
  res.redirect('/admin/projects');
}));

router.post('/projects/:id', wrap(async (req, res) => {
  const id = userId(req);
  const { errors, jo, name, ag, budget } = readProject(req.body, true);
  if (!id) errors.push('Unknown project.');
  if (errors.length) { errors.forEach((e) => req.flash('error', e)); return res.redirect('/admin/projects'); }

  const c = await pool.getConnection();
  try {
    await c.beginTransaction();
    const [[old]] = await c.query('SELECT jo_no FROM projects WHERE id = ? FOR UPDATE', [id]);
    if (!old) {
      await c.rollback();
      req.flash('error', 'Unknown project.');
      return res.redirect('/admin/projects');
    }

    await c.query('UPDATE projects SET jo_no = ?, project_name = ?, ag_no = ?, total_budget = ? WHERE id = ?', [jo, name, ag, budget, id]);

    if (old.jo_no !== jo) {
      await c.query('INSERT INTO jo_history (old_jo, new_jo, actor_id) VALUES (?, ?, ?)', [old.jo_no, jo, req.session.userId]);
      // Expense items use the JO No. as their account no. Do this before renaming the requests.
      await c.query(
        'UPDATE request_items i JOIN requests r ON r.id = i.request_id SET i.account_no = ? WHERE r.jo_no = ?',
        [jo, old.jo_no]);
      // Move the requests to the new JO No. Their JV Nos. stay as they are: a JV No. identifies the request and never changes.
      await c.query('UPDATE requests SET jo_no = ?, updated_at = updated_at WHERE jo_no = ?', [jo, old.jo_no]);
    }

    await c.commit();
    req.flash('success', 'Project saved.');
  } catch (e) {
    await c.rollback();
    if (e.code !== 'ER_DUP_ENTRY') throw e;
    req.flash('error', `JO No. ${jo} is already in use.`);
  } finally {
    c.release();
  }
  res.redirect('/admin/projects');
}));

// Only a JO No. that no request uses can be deleted.
router.post('/projects/:id/delete', wrap(async (req, res) => {
  const id = userId(req);
  const [r] = id ? await pool.query('DELETE p FROM projects p WHERE p.id = ? AND NOT EXISTS (SELECT 1 FROM requests r WHERE r.jo_no = p.jo_no)', [id]) : [{ affectedRows: 0 }];
  req.flash(r.affectedRows ? 'success' : 'error', r.affectedRows ? 'Project deleted.' : 'This JO No. has requests, so it cannot be deleted.');
  res.redirect('/admin/projects');
}));

router.post('/users/:id/role', wrap(async (req, res) => {
  const id = Number(req.params.id);
  if (!ROLE_KEYS.includes(req.body.role)) { req.flash('error', 'Unknown role.'); return res.redirect('/admin/users'); }
  if (id === req.session.userId) { req.flash('error', 'You cannot change your own role.'); return res.redirect('/admin/users'); }
  await pool.query('UPDATE users SET role = ? WHERE id = ?', [req.body.role, id]);
  req.flash('success', 'Role updated.');
  res.redirect('/admin/users');
}));

router.post('/users/:id/approve', wrap(async (req, res) => {
  await pool.query('UPDATE users SET approved = 1 WHERE id = ? AND email_verified = 1', [Number(req.params.id)]);
  req.flash('success', 'Account approved.');
  res.redirect('/admin/users');
}));

// Freeze = the person cannot log in and is signed out at once. Nothing is deleted, so it can be undone.
router.post('/users/:id/freeze', wrap(async (req, res) => {
  const id = userId(req);
  const freeze = req.body.freeze === '1' ? 1 : 0;
  if (!id) { req.flash('error', 'Unknown user.'); return res.redirect('/admin/users'); }
  if (id === req.session.userId) { req.flash('error', 'You cannot freeze your own account.'); return res.redirect('/admin/users'); }
  const [r] = await pool.query('UPDATE users SET frozen = ? WHERE id = ?', [freeze, id]);
  req.flash(r.affectedRows ? 'success' : 'error', r.affectedRows ? (freeze ? 'Account frozen. They are signed out.' : 'Account unfrozen.') : 'Unknown user.');
  res.redirect('/admin/users');
}));

// Delete is allowed only for accounts with no request history (requests keep their audit trail). Otherwise freeze.
router.post('/users/:id/delete', wrap(async (req, res) => {
  const id = userId(req);
  if (!id) { req.flash('error', 'Unknown user.'); return res.redirect('/admin/users'); }
  if (id === req.session.userId) { req.flash('error', 'You cannot delete your own account.'); return res.redirect('/admin/users'); }
  const refused = 'This person has request history, so the account cannot be deleted. Freeze it instead.';
  const [[a]] = await pool.query(
    'SELECT ((SELECT COUNT(*) FROM requests WHERE requester_id = ? OR approver_id = ? OR ae_reviewer_id = ? OR liquidator_id = ?) + (SELECT COUNT(*) FROM request_history WHERE actor_id = ?)) AS n', [id, id, id, id, id]);
  if (a.n > 0) { req.flash('error', refused); return res.redirect('/admin/users'); }
  try {
    const [r] = await pool.query('DELETE FROM users WHERE id = ?', [id]);
    req.flash(r.affectedRows ? 'success' : 'error', r.affectedRows ? 'Account deleted.' : 'Unknown user.');
  } catch (e) {
    if (e.code === 'ER_ROW_IS_REFERENCED_2') req.flash('error', refused);     // a request was created a moment ago
    else throw e;
  }
  res.redirect('/admin/users');
}));

module.exports = router;
