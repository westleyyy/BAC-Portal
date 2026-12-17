const crypto = require('crypto');
const { ROLES } = require('../lib/roles');
const pool = require('../config/db');
const { removeFiles } = require('../lib/uploads');
const inbox = require('../lib/inbox');

// Forward errors from async route handlers to the error handler.
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

// New session id (on login, prevents session fixation). It gets its form token right away, so the session saved before
// the redirect is complete: otherwise the next page adds the token later, and a request that arrives before that save
// gets a different token ("Your form expired").
const regenerate = (req) => new Promise((resolve, reject) => req.session.regenerate((e) => {
  if (e) return reject(e);
  req.session.csrf = crypto.randomBytes(32).toString('hex');
  resolve();
}));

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
const MULTIPART_PATHS = /^\/requests(\/\d+\/(resubmit|liquidation|topup|giveback))?$/;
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
    const [rows] = await pool.query(
      'SELECT id, full_name, role, ag_no, email_verified, approved, frozen, (SELECT COUNT(*) FROM notifications n WHERE n.user_id = users.id AND n.is_read = 0) AS unread FROM users WHERE id = ?', [req.session.userId]);
    const u = rows[0];
    if (!u || !u.email_verified || !u.approved || u.frozen) {
      return req.session.destroy(() => { res.clearCookie('ba.sid'); res.redirect('/login'); });
    }
    req.session.role = u.role;
    req.session.fullName = u.full_name;
    req.user = { id: u.id, name: u.full_name, role: u.role, ag: u.ag_no };
    const todo = await inbox.todo(pool, req.user).catch(() => []);       // requests waiting for this person, read live
    const updates = Number(u.unread) || 0;                                // unread updates (approved, released, liquidated...)
    res.locals.todoItems = todo;
    res.locals.currentUser = { id: u.id, name: u.full_name, role: u.role, roleLabel: ROLES[u.role], ag: u.ag_no, unread: todo.length + updates, unreadUpdates: updates };
    next();
  } catch (err) { next(err); }
}

const requireRole = (...roles) => (req, res, next) =>
  roles.includes(req.session.role)
    ? next()
    : res.status(403).render('error', { title: 'Not allowed', message: 'Your role does not have access to this page.' });

module.exports = { wrap, regenerate, flash, csrf, verifyCsrfBody, requireLogin, requireRole };
