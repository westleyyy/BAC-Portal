const express = require('express');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const rateLimit = require('express-rate-limit');
const pool = require('../config/db');
const { sendOtpEmail, sendDeviceOtpEmail, sendResetEmail, sendNotice } = require('../lib/mailer');
const { invalidateUserSessions } = require('../lib/session-invalidation');
const v = require('../lib/validators');
const otp = require('../lib/otp');
const { wrap, regenerate } = require('../middleware/security');

const router = express.Router();
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', 12);   // keeps login timing the same for unknown users
const MAX_LOGIN_FAILS = 5;
const LOCK_MS = 10 * 60 * 1000;
const LOGIN_LOCK_MS = 15 * 60 * 1000;
const RESET_COOLDOWN_MS = 60 * 1000;
const RESET_WINDOW_MS = 15 * 60 * 1000;
const MAX_RESET_REQUESTS = 3;
const TRUSTED_DEVICE_MS = 30 * 24 * 60 * 60 * 1000;
const loginAttempts = new Map();
const otpRequests = new Map();
const secret = () => process.env.SESSION_SECRET;

const normalizeIdentifier = (value) => String(value || '').trim().toLowerCase();
const minutesRemaining = (until, now) => Math.max(1, Math.ceil((until - now) / 60000));
const waitText = (ms) => {
  const seconds = Math.max(1, Math.ceil(ms / 1000));
  if (seconds < 60) return `${seconds} second${seconds === 1 ? '' : 's'}`;
  const minutes = Math.ceil(seconds / 60);
  return `${minutes} minute${minutes === 1 ? '' : 's'}`;
};

function recordLoginFailure(identifier, now) {
  const attempt = loginAttempts.get(identifier) || { failures: 0, lockedUntil: 0 };
  attempt.failures += 1;
  if (attempt.failures >= MAX_LOGIN_FAILS) attempt.lockedUntil = now + LOGIN_LOCK_MS;
  loginAttempts.set(identifier, attempt);
}

function otpRequestStatus(identifier, now) {
  const timestamps = (otpRequests.get(identifier) || []).filter((time) => now - time < RESET_WINDOW_MS);
  if (timestamps.length) {
    const cooldown = RESET_COOLDOWN_MS - (now - timestamps[timestamps.length - 1]);
    if (cooldown > 0) return { allowed: false, wait: cooldown, reason: 'cooldown' };
  }
  if (timestamps.length >= MAX_RESET_REQUESTS) {
    return { allowed: false, wait: RESET_WINDOW_MS - (now - timestamps[0]), reason: 'limit' };
  }
  return { allowed: true, timestamps };
}

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, limit: 40, standardHeaders: true, legacyHeaders: false,
  handler: (req, res) => res.status(429).render('error', { title: 'Slow down', message: 'Too many requests from this device. Please wait a few minutes.' }),
});

const getUser = async (id) => (await pool.query('SELECT * FROM users WHERE id = ?', [id]))[0][0];

// Create and email a fresh code. Returns { ok, message }.
async function issueOtp(user, sendEmail = sendOtpEmail) {
  const now = Date.now();
  const last = Number(user.otp_last_sent_at) || 0;
  if (now - last < otp.RESEND_COOLDOWN_MS) {
    return { ok: false, message: `Please wait ${Math.ceil((otp.RESEND_COOLDOWN_MS - (now - last)) / 1000)} seconds before requesting another code.` };
  }
  const count = now - last < 3600 * 1000 ? user.otp_send_count : 0;
  if (count >= otp.MAX_SENDS_PER_HOUR) return { ok: false, message: 'Too many codes requested. Please try again in about an hour.' };

  const code = otp.generateOtp();
  try {
    await sendEmail(user.email, user.full_name, code);
  } catch (err) {
    console.error('Could not send OTP email:', err.code || '', String(err.message).split('\n')[0]);
    return { ok: false, message: 'We could not send the email right now. Please press Resend OTP in a moment.' };
  }
  await pool.query(
    'UPDATE users SET otp_hash = ?, otp_expires_at = ?, otp_attempts = 0, otp_last_sent_at = ?, otp_send_count = ? WHERE id = ?',
    [otp.hashOtp(user.id, code, secret()), now + otp.OTP_TTL_MS, now, count + 1, user.id]);
  return { ok: true, message: `A 6-digit code was sent to ${otp.maskEmail(user.email)}.` };
}

const clearOtp = (id) => pool.query('UPDATE users SET otp_hash = NULL, otp_expires_at = NULL, otp_attempts = 0 WHERE id = ?', [id]);
const hashDeviceToken = (token) => crypto.createHash('sha256').update(token).digest('hex');
const deviceCookieOptions = {
  httpOnly: true,
  sameSite: 'lax',
  secure: process.env.NODE_ENV === 'production',
  maxAge: TRUSTED_DEVICE_MS,
  path: '/',
};

function completeLogin(req, user) {
  Object.assign(req.session, { userId: user.id, username: user.username, fullName: user.full_name, role: user.role });
}

// ---------- Register ----------
router.get('/register', (req, res) => {
  if (req.session.userId) return res.redirect('/dashboard');
  res.render('register', { form: {} });
});

router.post('/register', authLimiter, wrap(async (req, res) => {
  const form = {
    fullName: String(req.body.full_name || '').replace(/\s+/g, ' ').trim(),
    username: String(req.body.username || '').trim(),
    email: v.normalizeEmail(req.body.email),
  };
  const password = String(req.body.password || '');
  const errors = v.validateRegistration({ ...form, password, confirm: String(req.body.confirm_password || '') });

  if (!errors.length) {
    const canon = v.canonicalGmail(form.email);
    // release names held by signups that were never verified within 24 hours
    await pool.query(
      'DELETE FROM users WHERE email_verified = 0 AND created_at < (NOW() - INTERVAL 1 DAY) AND (email_canonical = ? OR username = ?)',
      [canon, form.username]);
    const [byMail] = await pool.query('SELECT email_verified FROM users WHERE email_canonical = ?', [canon]);
    const [byName] = await pool.query('SELECT id FROM users WHERE username = ?', [form.username]);
    if (byMail.length) {
      errors.push(byMail[0].email_verified
        ? 'This Gmail is already registered. Try logging in.'
        : 'This Gmail is registered but not verified yet. Log in to finish verification.');
    }
    if (byName.length) errors.push('That username is already taken.');
  }
  if (errors.length) {
    errors.forEach((e) => res.flashNow('error', e));
    return res.status(400).render('register', { form });
  }

  const hash = await bcrypt.hash(password, 12);
  const approved = process.env.REQUIRE_ADMIN_APPROVAL === '0' ? 1 : 0;   // approval is required unless switched off in .env
  let id;
  try {
    const [r] = await pool.query(
      'INSERT INTO users (full_name, username, email, email_canonical, password_hash, role, email_verified, approved) VALUES (?, ?, ?, ?, ?, ?, 0, ?)',
      [form.fullName, form.username, form.email, v.canonicalGmail(form.email), hash, 'AE', approved]);
    id = r.insertId;
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY') {
      res.flashNow('error', 'That username or Gmail is already registered.');
      return res.status(409).render('register', { form });
    }
    throw err;
  }
  await regenerate(req);
  req.session.pendingUserId = id;
  const result = await issueOtp(await getUser(id));
  req.flash(result.ok ? 'success' : 'error', result.message);
  res.redirect('/verify-otp');
}));

// ---------- OTP verification ----------
async function pendingUser(req) {
  if (!req.session.pendingUserId) return null;
  const u = await getUser(req.session.pendingUserId);
  return u && !u.email_verified ? u : null;
}

router.get('/verify-otp', wrap(async (req, res) => {
  const user = await pendingUser(req);
  if (!user) { req.flash('error', 'Please log in or register first.'); return res.redirect('/login'); }
  renderVerify(res, user);
}));

function renderVerify(res, user) {
  const now = Date.now();
  const active = user.otp_hash && Number(user.otp_expires_at) > now;
  res.render('verify-otp', {
    email: otp.maskEmail(user.email),
    remaining: active ? Math.ceil((Number(user.otp_expires_at) - now) / 1000) : 0,
    wait: Math.max(0, Math.ceil((otp.RESEND_COOLDOWN_MS - (now - (Number(user.otp_last_sent_at) || 0))) / 1000)),
  });
}

router.post('/verify-otp', authLimiter, wrap(async (req, res) => {
  let user = await pendingUser(req);
  if (!user) { req.flash('error', 'Please log in or register first.'); return res.redirect('/login'); }
  const code = String(req.body.otp || '').trim();
  const now = Date.now();

  if (!user.otp_hash || !user.otp_expires_at) {
    res.flashNow('error', 'No active code. Press Resend OTP to get a new one.');
  } else if (now > Number(user.otp_expires_at)) {
    await clearOtp(user.id);
    res.flashNow('error', 'That code has expired. Press Resend OTP to get a new one.');
  } else if (user.otp_attempts >= otp.MAX_ATTEMPTS) {
    await clearOtp(user.id);
    res.flashNow('error', 'Too many wrong attempts. Press Resend OTP to get a new code.');
  } else if (!/^\d{6}$/.test(code)) {
    res.flashNow('error', 'Enter the 6-digit code.');
  } else if (otp.safeEqual(user.otp_hash, otp.hashOtp(user.id, code, secret()))) {
    // single use: only one request can match and clear the stored hash
    const [r] = await pool.query(
      'UPDATE users SET email_verified = 1, otp_hash = NULL, otp_expires_at = NULL, otp_attempts = 0, otp_send_count = 0 WHERE id = ? AND otp_hash = ?',
      [user.id, user.otp_hash]);
    if (r.affectedRows === 1) {
      await regenerate(req);
      req.flash('success', user.approved
        ? 'Your Gmail is verified. You can log in now.'
        : 'Your Gmail is verified. An Admin must approve your account before you can log in.');
      return res.redirect('/login');
    }
    res.flashNow('error', 'That code was already used. Request a new one.');
  } else {
    const attempts = user.otp_attempts + 1;
    await pool.query('UPDATE users SET otp_attempts = ? WHERE id = ?', [attempts, user.id]);
    const left = otp.MAX_ATTEMPTS - attempts;
    if (left <= 0) {
      await clearOtp(user.id);
      res.flashNow('error', 'Too many wrong attempts. Press Resend OTP to get a new code.');
    } else {
      res.flashNow('error', `Incorrect code. ${left} attempt${left === 1 ? '' : 's'} left.`);
    }
  }
  renderVerify(res, await getUser(user.id));
}));

router.post('/resend-otp', authLimiter, wrap(async (req, res) => {
  const user = await pendingUser(req);
  if (!user) return res.redirect('/login');
  const identifier = normalizeIdentifier(user.email);
  const now = Date.now();
  const requestStatus = otpRequestStatus(identifier, now);
  if (!requestStatus.allowed) {
    const message = requestStatus.reason === 'cooldown'
      ? `Please wait ${waitText(requestStatus.wait)} before requesting another OTP.`
      : `Too many OTP requests. Please wait ${waitText(requestStatus.wait)} before trying again.`;
    req.flash('error', message);
    return res.redirect('/verify-otp');
  }
  otpRequests.set(identifier, [...requestStatus.timestamps, now]);
  const result = await issueOtp(user);
  req.flash(result.ok ? 'success' : 'error', result.message);
  res.redirect('/verify-otp');
}));

// ---------- Trusted-device verification ----------
async function pendingDeviceUser(req) {
  if (!req.session.pending_2fa_user_id) return null;
  const user = await getUser(req.session.pending_2fa_user_id);
  return user && user.email_verified && user.approved && !user.frozen ? user : null;
}

function renderDeviceVerify(res, user) {
  const now = Date.now();
  const active = user.otp_hash && Number(user.otp_expires_at) > now;
  res.render('verify-device', {
    email: otp.maskEmail(user.email),
    remaining: active ? Math.ceil((Number(user.otp_expires_at) - now) / 1000) : 0,
    wait: Math.max(0, Math.ceil((otp.RESEND_COOLDOWN_MS - (now - (Number(user.otp_last_sent_at) || 0))) / 1000)),
  });
}

router.get('/login/verify-device', wrap(async (req, res) => {
  const user = await pendingDeviceUser(req);
  if (!user) {
    delete req.session.pending_2fa_user_id;
    req.flash('error', 'Please log in again to verify this device.');
    return res.redirect('/login');
  }
  renderDeviceVerify(res, user);
}));

router.post('/login/verify-device', authLimiter, wrap(async (req, res) => {
  const user = await pendingDeviceUser(req);
  if (!user) {
    delete req.session.pending_2fa_user_id;
    req.flash('error', 'Please log in again to verify this device.');
    return res.redirect('/login');
  }

  const code = String(req.body.otp || '').trim();
  const now = Date.now();
  if (!user.otp_hash || !user.otp_expires_at) {
    res.flashNow('error', 'No active code. Press Resend OTP to get a new one.');
  } else if (now > Number(user.otp_expires_at)) {
    await clearOtp(user.id);
    res.flashNow('error', 'That code has expired. Press Resend OTP to get a new one.');
  } else if (user.otp_attempts >= otp.MAX_ATTEMPTS) {
    await clearOtp(user.id);
    res.flashNow('error', 'Too many wrong attempts. Press Resend OTP to get a new code.');
  } else if (!/^\d{6}$/.test(code)) {
    res.flashNow('error', 'Enter the 6-digit code.');
  } else if (otp.safeEqual(user.otp_hash, otp.hashOtp(user.id, code, secret()))) {
    const [result] = await pool.query(
      'UPDATE users SET otp_hash = NULL, otp_expires_at = NULL, otp_attempts = 0, otp_send_count = 0 WHERE id = ? AND otp_hash = ? AND otp_expires_at > ? AND otp_attempts < ?',
      [user.id, user.otp_hash, now, otp.MAX_ATTEMPTS]);
    if (result.affectedRows === 1) {
      delete req.session.pending_2fa_user_id;
      await regenerate(req);
      completeLogin(req, user);

      if (req.body.trust_device === '1') {
        const token = crypto.randomBytes(32).toString('base64url');
        const userAgent = String(req.get('user-agent') || '').slice(0, 512);
        const ipAddress = String(req.ip || req.socket.remoteAddress || '').slice(0, 45);
        await pool.query(
          'INSERT INTO trusted_devices (user_id, token_hash, user_agent, ip_address, expires_at, last_used_at) VALUES (?, ?, ?, ?, DATE_ADD(NOW(), INTERVAL 30 DAY), NOW())',
          [user.id, hashDeviceToken(token), userAgent, ipAddress]);
        res.cookie('bac_device_token', token, deviceCookieOptions);
      } else {
        res.clearCookie('bac_device_token', { httpOnly: true, sameSite: 'lax', secure: deviceCookieOptions.secure, path: '/' });
      }

      req.flash('success', 'You are now logged in.');
      return res.redirect('/dashboard');
    }
    res.flashNow('error', 'That code was already used. Request a new one.');
  } else {
    const attempts = user.otp_attempts + 1;
    await pool.query('UPDATE users SET otp_attempts = ? WHERE id = ?', [attempts, user.id]);
    const left = otp.MAX_ATTEMPTS - attempts;
    if (left <= 0) {
      await clearOtp(user.id);
      res.flashNow('error', 'Too many wrong attempts. Press Resend OTP to get a new code.');
    } else {
      res.flashNow('error', `Incorrect code. ${left} attempt${left === 1 ? '' : 's'} left.`);
    }
  }
  renderDeviceVerify(res, await getUser(user.id));
}));

router.post('/login/resend-device-otp', authLimiter, wrap(async (req, res) => {
  const user = await pendingDeviceUser(req);
  if (!user) {
    delete req.session.pending_2fa_user_id;
    req.flash('error', 'Please log in again to verify this device.');
    return res.redirect('/login');
  }
  const identifier = normalizeIdentifier(user.email);
  const now = Date.now();
  const requestStatus = otpRequestStatus(identifier, now);
  if (!requestStatus.allowed) {
    const message = requestStatus.reason === 'cooldown'
      ? `Please wait ${waitText(requestStatus.wait)} before requesting another OTP.`
      : `Too many OTP requests. Please wait ${waitText(requestStatus.wait)} before trying again.`;
    req.flash('error', message);
    return res.redirect('/login/verify-device');
  }
  otpRequests.set(identifier, [...requestStatus.timestamps, now]);
  const details = {
    userAgent: String(req.get('user-agent') || '').slice(0, 512),
    ipAddress: String(req.ip || req.socket.remoteAddress || '').slice(0, 45),
  };
  const result = await issueOtp(user, (email, name, code) => sendDeviceOtpEmail(email, name, code, details));
  req.flash(result.ok ? 'success' : 'error', result.message);
  res.redirect('/login/verify-device');
}));

// ---------- Login / logout ----------
router.get('/login', (req, res) => {
  if (req.session.userId) return res.redirect('/dashboard');
  res.render('login', { identifier: '' });
});

router.post('/login', authLimiter, wrap(async (req, res) => {
  const identifier = normalizeIdentifier(req.body.identifier);
  const password = String(req.body.password || '');
  const now = Date.now();
  const loginAttempt = loginAttempts.get(identifier);
  if (loginAttempt && loginAttempt.lockedUntil > now) {
    res.flashNow('error', `Too many failed attempts. Try again in ${minutesRemaining(loginAttempt.lockedUntil, now)} minute${minutesRemaining(loginAttempt.lockedUntil, now) === 1 ? '' : 's'}.`);
    return res.status(429).render('login', { identifier });
  }
  if (loginAttempt && loginAttempt.lockedUntil <= now) loginAttempts.delete(identifier);

  const canon = v.isValidGmail(identifier) ? v.canonicalGmail(identifier) : null;
  const [rows] = await pool.query('SELECT * FROM users WHERE username = ? OR email_canonical = ? LIMIT 1', [identifier, canon]);
  const user = rows[0];

  if (user && Number(user.locked_until) > now) {
    res.flashNow('error', `Too many failed attempts. Try again in ${minutesRemaining(Number(user.locked_until), now)} minute${minutesRemaining(Number(user.locked_until), now) === 1 ? '' : 's'}.`);
    return res.status(429).render('login', { identifier });
  }
  const match = await bcrypt.compare(password, user ? user.password_hash : DUMMY_HASH);
  if (!user || !match) {
    recordLoginFailure(identifier, now);
    if (user) {
      const fails = user.failed_logins + 1;
      await pool.query('UPDATE users SET failed_logins = ?, locked_until = ? WHERE id = ?',
        fails >= MAX_LOGIN_FAILS ? [0, now + LOCK_MS, user.id] : [fails, null, user.id]);
    }
    res.flashNow('error', 'Incorrect username/Gmail or password.');
    return res.status(401).render('login', { identifier });
  }
  loginAttempts.delete(identifier);
  await pool.query('UPDATE users SET failed_logins = 0, locked_until = NULL WHERE id = ?', [user.id]);

  if (user.frozen) {
    res.flashNow('error', 'This account is frozen. Please contact the Web Admin.');
    return res.status(403).render('login', { identifier });
  }
  if (!user.email_verified) {                       // not verified: no dashboard, go to OTP page
    await regenerate(req);
    req.session.pendingUserId = user.id;
    if (!user.otp_hash || Number(user.otp_expires_at) < now) {
      const r = await issueOtp(user);
      req.flash(r.ok ? 'success' : 'error', r.message);
    } else {
      req.flash('error', 'Please enter the code we emailed you to verify your Gmail.');
    }
    return res.redirect('/verify-otp');
  }
  if (!user.approved) {
    res.flashNow('error', 'Your account is waiting for Admin approval.');
    return res.status(403).render('login', { identifier });
  }

  await pool.query('DELETE FROM trusted_devices WHERE user_id = ? AND expires_at <= NOW()', [user.id]);
  const token = req.cookies && req.cookies.bac_device_token;
  let trustedDevice = null;
  if (typeof token === 'string' && /^[A-Za-z0-9_-]{43}$/.test(token)) {
    const [devices] = await pool.query(
      'SELECT id FROM trusted_devices WHERE user_id = ? AND token_hash = ? AND expires_at > NOW() LIMIT 1',
      [user.id, hashDeviceToken(token)]);
    trustedDevice = devices[0] || null;
  }
  if (trustedDevice) {
    const [updated] = await pool.query(
      'UPDATE trusted_devices SET last_used_at = NOW() WHERE id = ? AND user_id = ? AND expires_at > NOW()',
      [trustedDevice.id, user.id]);
    if (updated.affectedRows === 1) {
      await regenerate(req);
      completeLogin(req, user);
      return res.redirect('/dashboard');
    }
  }

  await regenerate(req);
  req.session.pending_2fa_user_id = user.id;
  const details = {
    userAgent: String(req.get('user-agent') || '').slice(0, 512),
    ipAddress: String(req.ip || req.socket.remoteAddress || '').slice(0, 45),
  };
  const result = await issueOtp(user, (email, name, code) => sendDeviceOtpEmail(email, name, code, details));
  req.flash(result.ok ? 'success' : 'error', result.message);
  res.redirect('/login/verify-device');
}));

// ---------- Forgot / reset password ----------
// The answers are identical whether or not the account exists, so this page cannot be used to find out who has an account.
const resetHash = (id, code) => otp.hashOtp('reset:' + id, code, secret());   // a verification code can never be used as a reset code
const logMailError = (what) => (err) => console.error(`${what}:`, err.code || '', String(err.message).split('\n')[0]);

router.get('/forgot-password', (req, res) => {
  if (req.session.userId) return res.redirect('/dashboard');
  res.render('forgot-password', { identifier: '' });
});

router.post('/forgot-password', authLimiter, wrap(async (req, res) => {
  const identifier = normalizeIdentifier(req.body.identifier).slice(0, 254);
  const now = Date.now();
  const requestStatus = otpRequestStatus(identifier, now);
  if (!requestStatus.allowed) {
    const message = requestStatus.reason === 'cooldown'
      ? `Please wait ${waitText(requestStatus.wait)} before requesting another reset code.`
      : `Too many reset requests. Please wait ${waitText(requestStatus.wait)} before trying again.`;
    res.flashNow('error', message);
    return res.status(429).render('forgot-password', { identifier });
  }
  otpRequests.set(identifier, [...requestStatus.timestamps, now]);

  const canon = v.isValidGmail(identifier) ? v.canonicalGmail(identifier) : null;
  const [rows] = await pool.query('SELECT * FROM users WHERE username = ? OR email_canonical = ? LIMIT 1', [identifier, canon]);
  const user = rows[0];
  req.session.resetUserId = user ? user.id : 0;

  if (user && user.email_verified && !user.frozen) {
    const last = Number(user.otp_last_sent_at) || 0;
    const count = now - last < 3600 * 1000 ? user.otp_send_count : 0;
    if (now - last >= otp.RESEND_COOLDOWN_MS && count < otp.MAX_SENDS_PER_HOUR) {
      const code = otp.generateOtp();
      await pool.query(
        'UPDATE users SET otp_hash = ?, otp_expires_at = ?, otp_attempts = 0, otp_last_sent_at = ?, otp_send_count = ? WHERE id = ?',
        [resetHash(user.id, code), now + otp.OTP_TTL_MS, now, count + 1, user.id]);
      sendResetEmail(user.email, user.full_name, code).catch(logMailError('Could not send reset email'));   // not awaited: same response time for every account
    }
  }
  req.flash('success', 'If that account exists, we emailed a 6-digit code to its Gmail. It expires in 5 minutes.');
  res.redirect('/reset-password');
}));

router.get('/reset-password', (req, res) => {
  if (req.session.resetUserId === undefined) return res.redirect('/forgot-password');
  res.render('reset-password');
});

router.post('/reset-password', authLimiter, wrap(async (req, res) => {
  const id = req.session.resetUserId;
  if (id === undefined) return res.redirect('/forgot-password');
  const fail = (msg) => { res.flashNow('error', msg); return res.status(400).render('reset-password'); };

  const code = String(req.body.otp || '').trim();
  const password = String(req.body.password || '');
  const problem = !/^\d{6}$/.test(code) ? 'Enter the 6-digit code.' : v.passwordProblem(password) || (password !== String(req.body.confirm || '') ? 'Passwords do not match.' : null);
  if (problem) return fail(problem);          // typing mistakes do not use up a code attempt

  const BAD = 'That code is incorrect or has expired. Go back and request a new one.';
  const user = id ? await getUser(id) : null;
  const now = Date.now();
  if (!user || !user.email_verified || user.frozen || !user.otp_hash) return fail(BAD);
  if (now > Number(user.otp_expires_at) || user.otp_attempts >= otp.MAX_ATTEMPTS) { await clearOtp(user.id); return fail(BAD); }

  if (!otp.safeEqual(user.otp_hash, resetHash(user.id, code))) {
    if (user.otp_attempts + 1 >= otp.MAX_ATTEMPTS) await clearOtp(user.id);
    else await pool.query('UPDATE users SET otp_attempts = otp_attempts + 1 WHERE id = ?', [user.id]);
    return fail(BAD);
  }
  const hash = await bcrypt.hash(password, 12);
  const signOutOtherDevices = req.body.sign_out_other_devices === '1';
  const connection = await pool.getConnection();
  let updated = false;
  try {
    await connection.beginTransaction();
    // Single use: only one request can match and clear the stored code.
    const [result] = await connection.query(
      'UPDATE users SET password_hash = ?, otp_hash = NULL, otp_expires_at = NULL, otp_attempts = 0, otp_send_count = 0, failed_logins = 0, locked_until = NULL WHERE id = ? AND otp_hash = ?',
      [hash, user.id, user.otp_hash]);
    if (result.affectedRows === 1) {
      if (signOutOtherDevices) {
        await connection.query('DELETE FROM trusted_devices WHERE user_id = ?', [user.id]);
        await invalidateUserSessions(user.id, null, connection);
      }
      await connection.commit();
      updated = true;
    } else {
      await connection.rollback();
    }
  } catch (err) {
    try { await connection.rollback(); } catch (_) { /* ignore rollback errors */ }
    throw err;
  } finally {
    connection.release();
  }
  if (!updated) return fail(BAD);

  await regenerate(req);
  sendNotice(user.email, 'Your portal password was changed', ['Your Brand Ambassadors portal password was just changed.', 'If this was not you, contact the Web Admin right away.']).catch(logMailError('Could not send password-changed notice'));
  req.flash('success', signOutOtherDevices
    ? 'Password changed. All devices have been signed out. Log in with your new password.'
    : 'Password changed. Log in with your new password.');
  res.redirect('/login');
}));

router.post('/logout', (req, res, next) => {
  req.session.destroy((err) => {
    if (err) return next(err);
    res.clearCookie('ba.sid');
    res.redirect('/login');
  });
});

module.exports = router;
