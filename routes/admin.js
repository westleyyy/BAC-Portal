const express = require('express');
const pool = require('../config/db');
const { ROLES, ROLE_KEYS } = require('../lib/roles');
const { wrap, requireLogin, requireRole } = require('../middleware/security');

const router = express.Router();
router.use(requireLogin, requireRole('WEBADMIN'));

router.get('/users', wrap(async (req, res) => {
  const [users] = await pool.query(
    `SELECT u.id, u.full_name, u.username, u.email, u.role, u.email_verified, u.approved, u.frozen, u.created_at,
       ((SELECT COUNT(*) FROM requests r WHERE r.requester_id = u.id OR r.approver_id = u.id)
        + (SELECT COUNT(*) FROM request_history h WHERE h.actor_id = u.id)) AS activity
     FROM users u ORDER BY u.created_at DESC`);
  res.render('admin-users', { users, ROLES });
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

const userId = (req) => { const n = Number(req.params.id); return Number.isInteger(n) && n > 0 ? n : null; };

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
    'SELECT ((SELECT COUNT(*) FROM requests WHERE requester_id = ? OR approver_id = ?) + (SELECT COUNT(*) FROM request_history WHERE actor_id = ?)) AS n', [id, id, id]);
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
