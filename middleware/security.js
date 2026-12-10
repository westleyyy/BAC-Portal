const crypto = require('crypto');
const { ROLES } = require('../lib/roles');
const pool = require('../config/db');
const { removeFiles } = require('../lib/uploads');

// Forward errors from async route handlers to the error handler.
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

const regenerate = (req) => new Promise((resolve, reject) => req.session.regenerate((e) => (e ? reject(e) : resolve())));

function flash(req, res, next) {
  res.locals.messages = req.session.flash || [];
  delete req.session.flash;
  req.flash = (type, msg) => { (req.session.flash = req.session.flash || []).push({ type, msg }); };
  res.flashNow = (type, msg) => res.locals.messages.push({ type, msg });
  const u = req.session.userId;
  res.locals.currentUser = u ? { id: u, name: req.session.fullName, role: req.session.role, roleLabel: ROLES[req.session.role] } : null;
  next();
}

// Multipart forms (photo uploads) cannot be checked until the body is parsed, so only these paths may use them;
// those routes call verifyCsrfBody right after the upload middleware.
const MULTIPART_PATHS = /^\/requests(\/\d+\/resubmit)?$/;
const formExpired = (res) => res.status(403).render('error', { title: 'Form expired', message: 'Your form expired. Go back, refresh the page and try again.' });

function tokenOk(req) {
  const sent = Buffer.from(String((req.body && req.body._csrf) || ''));
  const real = Buffer.from(req.session.csrf);
  return sent.length === real.length && crypto.timingSafeEqual(sent, real);
}

function csrf(req, res, next) {
  if (!req.session.csrf) req.session.csrf = crypto.randomBytes(32).toString('hex');
  res.locals.csrfToken = req.session.csrf;
  if (req.method === 'POST') {
    if (req.is('multipart/form-data')) {
      if (!MULTIPART_PATHS.test(req.path)) return formExpired(res);
      return next();
    }
    if (!tokenOk(req)) return formExpired(res);
  }
  next();
}

function verifyCsrfBody(req, res, next) {
  if (tokenOk(req)) return next();
  removeFiles(req.files);
  return formExpired(res);
}

// Re-reads the user on every request, so a role change, a removed approval or a deleted account takes effect immediately.
async function requireLogin(req, res, next) {
  if (!req.session.userId) {
    req.flash('error', 'Please log in to continue.');
    return res.redirect('/login');
  }
  try {
    const [rows] = await pool.query('SELECT id, full_name, role, email_verified, approved, frozen FROM users WHERE id = ?', [req.session.userId]);
    const u = rows[0];
    if (!u || !u.email_verified || !u.approved || u.frozen) {
      return req.session.destroy(() => { res.clearCookie('ba.sid'); res.redirect('/login'); });
    }
    req.session.role = u.role;
    req.session.fullName = u.full_name;
    req.user = { id: u.id, name: u.full_name, role: u.role };
    res.locals.currentUser = { id: u.id, name: u.full_name, role: u.role, roleLabel: ROLES[u.role] };
    next();
  } catch (err) { next(err); }
}

const requireRole = (...roles) => (req, res, next) =>
  roles.includes(req.session.role)
    ? next()
    : res.status(403).render('error', { title: 'Not allowed', message: 'Your role does not have access to this page.' });

module.exports = { wrap, regenerate, flash, csrf, verifyCsrfBody, requireLogin, requireRole };
