const express = require('express');
const bcrypt = require('bcryptjs');
const pool = require('../config/db');
const v = require('../lib/validators');
const { wrap, requireLogin } = require('../middleware/security');

const router = express.Router();

router.use(requireLogin);

router.get('/', wrap(async (req, res) => {
  const [rows] = await pool.query(
    'SELECT username, email, full_name, role, ag_no FROM users WHERE id = ?',
    [req.session.userId]);
  const user = rows[0];
  if (!user) {
    req.flash('error', 'Your profile could not be loaded.');
    return res.redirect('/dashboard');
  }
  res.render('profile', { user });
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

// Change the username used to log in. Needs the current password; usernames are unique (not case-sensitive).
router.post('/change-username', wrap(async (req, res) => {
  const username = String(req.body.username || '').trim();
  const currentPassword = String(req.body.current_password || '');
  if (!v.isValidUsername(username)) {
    req.flash('error', 'Username must be 3-30 characters: letters, numbers, dots or underscores.');
    return res.redirect('/profile');
  }
  const [rows] = await pool.query('SELECT username, password_hash FROM users WHERE id = ?', [req.session.userId]);
  const user = rows[0];
  if (!user || !(await bcrypt.compare(currentPassword, user.password_hash))) {
    req.flash('error', 'Current password is incorrect.');
    return res.redirect('/profile');
  }
  if (username === user.username) {
    req.flash('error', 'That is already your username.');
    return res.redirect('/profile');
  }
  try {
    await pool.query('UPDATE users SET username = ? WHERE id = ?', [username, req.session.userId]);
  } catch (e) {
    if (e.code !== 'ER_DUP_ENTRY') throw e;
    req.flash('error', 'That username is already taken.');
    return res.redirect('/profile');
  }
  req.session.username = username;
  req.flash('success', `Username changed to ${username}. Use it the next time you log in.`);
  res.redirect('/profile');
}));

module.exports = router;
