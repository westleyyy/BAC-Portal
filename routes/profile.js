const express = require('express');
const bcrypt = require('bcryptjs');
const pool = require('../config/db');
const v = require('../lib/validators');
const { wrap, requireLogin } = require('../middleware/security');

const router = express.Router();

router.use(requireLogin);

router.get('/', wrap(async (req, res) => {
  const [rows] = await pool.query(
    'SELECT email, full_name, role, ag_no FROM users WHERE id = ?',
    [req.session.userId]);
  const user = rows[0];
  if (!user) {
    req.flash('error', 'Your profile could not be loaded.');
    return res.redirect('/dashboard');
  }
  res.render('profile', { user });
}));

router.post('/update-name', wrap(async (req, res) => {
  const fullName = String(req.body.full_name || '').replace(/\s+/g, ' ').trim();
  if (fullName.length < 2 || fullName.length > 80) {
    req.flash('error', 'Enter your full name (2 to 80 characters).');
    return res.redirect('/profile');
  }

  await pool.query('UPDATE users SET full_name = ? WHERE id = ?', [fullName, req.session.userId]);
  req.session.fullName = fullName;
  req.session.user = { ...(req.session.user || {}), full_name: fullName, fullName };
  req.flash('success', 'Full name updated.');
  res.redirect('/profile');
}));

router.post('/change-password', wrap(async (req, res) => {
  const currentPassword = String(req.body.current_password || '');
  const newPassword = String(req.body.new_password || '');
  const confirmPassword = String(req.body.confirm_password || '');
  const problem = v.passwordProblem(newPassword)
    || (newPassword !== confirmPassword ? 'Passwords do not match.' : null);

  if (problem) {
    req.flash('error', problem);
    return res.redirect('/profile');
  }

  const [rows] = await pool.query('SELECT password_hash FROM users WHERE id = ?', [req.session.userId]);
  const user = rows[0];
  if (!user || !(await bcrypt.compare(currentPassword, user.password_hash))) {
    req.flash('error', 'Current password is incorrect.');
    return res.redirect('/profile');
  }

  const hash = await bcrypt.hash(newPassword, 12);
  await pool.query('UPDATE users SET password_hash = ? WHERE id = ?', [hash, req.session.userId]);
  req.flash('success', 'Password changed.');
  res.redirect('/profile');
}));

module.exports = router;
