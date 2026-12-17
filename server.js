require('dotenv').config();
const path = require('path');
const express = require('express');
const session = require('express-session');
const MySQLStore = require('express-mysql-session')(session);
const helmet = require('helmet');
const { dbOptions } = require('./config/db');
const { flash, csrf } = require('./middleware/security');
const R = require('./lib/requests');
const { ROLES } = require('./lib/roles');

if (!process.env.SESSION_SECRET || process.env.SESSION_SECRET.length < 32) {
  console.error('Set SESSION_SECRET in .env (32+ random characters). See .env.example.');
  process.exit(1);
}

const app = express();
const isProd = process.env.COOKIE_SECURE === '1';
if (process.env.TRUST_PROXY === '1') app.set('trust proxy', 1);   // needed behind Railway / Render / DigitalOcean

app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));
app.disable('x-powered-by');
Object.assign(app.locals, { appVersion: require('./package.json').version, money: R.money, refNo: R.refNo, statusClass: R.statusClass, fmtDate: R.fmtDate, STATUS: R.STATUS, ROLES, fmtSize: R.fmtSize, whereIs: R.whereIs, todoText: R.todoText, DONE: R.DONE, SETTLING: R.SETTLING, cents: R.cents, progressOf: R.progressOf, agingOf: R.agingOf, AGING_DAYS: R.AGING_DAYS });
app.use(helmet({
  contentSecurityPolicy: {
    directives: { ...helmet.contentSecurityPolicy.getDefaultDirectives(), 'upgrade-insecure-requests': isProd ? [] : null },
  },
}));
app.use(express.static(path.join(__dirname, 'public')));
app.use(express.urlencoded({ extended: false, limit: '10kb' }));

app.use(session({
  name: 'ba.sid',
  secret: process.env.SESSION_SECRET,
  store: new MySQLStore({ ...dbOptions, clearExpired: true, checkExpirationInterval: 15 * 60 * 1000 }),
  resave: false,
  saveUninitialized: true,                 // needed so the CSRF token survives before login
  rolling: true,
  cookie: { httpOnly: true, sameSite: 'lax', secure: isProd, maxAge: 8 * 60 * 60 * 1000 },
}));
// Save the session BEFORE sending a redirect. express-session otherwise sends the redirect while it is still writing
// the session to MySQL; the browser follows it at once, and if its next request arrives first it finds no session:
// the person is signed out (most often right after logging in) or a success / error message is lost.
app.use((req, res, next) => {
  const redirect = res.redirect;
  res.redirect = function (...args) {
    if (!req.session) return redirect.apply(res, args);          // signed out (session destroyed): nothing to save
    req.session.save((err) => (err ? next(err) : redirect.apply(res, args)));
  };
  next();
});
app.use(flash);
app.use(csrf);

app.get('/', (req, res) => res.redirect(req.session.userId ? '/dashboard' : '/login'));
app.use('/', require('./routes/auth'));
app.use('/profile', require('./routes/profile'));
app.use('/', require('./routes/requests'));
app.use('/admin', require('./routes/admin'));

app.use((req, res) => res.status(404).render('error', { title: 'Page not found', message: 'That page does not exist.' }));
app.use((err, req, res, next) => {          // eslint-disable-line no-unused-vars
  console.error(err);
  res.status(500).render('error', { title: 'Something went wrong', message: 'Please try again in a moment.' });
});

const port = Number(process.env.PORT) || 3000;
require('./lib/aging').start();
require('./lib/backup-schedule').start();
app.listen(port, () => console.log(`Portal running at http://localhost:${port}`));
