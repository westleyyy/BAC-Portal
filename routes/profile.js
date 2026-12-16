const express = require('express');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const pool = require('../config/db');
const v = require('../lib/validators');
const { invalidateUserSessions } = require('../lib/session-invalidation');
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
  const signOutOtherDevices = req.body.sign_out_other_devices === '1';
  const token = req.cookies && req.cookies.bac_device_token;
  const tokenHash = typeof token === 'string'
    ? crypto.createHash('sha256').update(token).digest('hex')
    : null;
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    await connection.query('UPDATE users SET password_hash = ? WHERE id = ?', [hash, req.session.userId]);
    if (signOutOtherDevices) {
      if (tokenHash) {
        await connection.query(
          'DELETE FROM trusted_devices WHERE user_id = ? AND token_hash <> ?',
          [req.session.userId, tokenHash]);
      } else {
        await connection.query('DELETE FROM trusted_devices WHERE user_id = ?', [req.session.userId]);
      }
      await invalidateUserSessions(req.session.userId, req.sessionID, connection);
    }
    await connection.commit();
  } catch (err) {
    try { await connection.rollback(); } catch (_) { /* ignore rollback errors */ }
    throw err;
  } finally {
    connection.release();
  }

  if (signOutOtherDevices) {
    req.flash('success', 'Password updated. All other devices have been signed out and will require OTP verification on next login.');
  } else {
    req.flash('success', 'Password updated. Other signed-in devices remain active.');
  }
  res.redirect('/profile');
}));

module.exports = router;
