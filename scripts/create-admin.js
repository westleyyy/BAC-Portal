// Creates the first Web Admin account (manages users) (already verified and approved). Run once: npm run create-admin
require('dotenv').config();
const readline = require('readline');
const bcrypt = require('bcryptjs');
const pool = require('../config/db');
const v = require('../lib/validators');

const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
const ask = (q, hidden = false) => new Promise((resolve) => {
  if (hidden) rl._writeToOutput = (s) => { if (s.includes(q)) rl.output.write(s); else rl.output.write('*'); };
  rl.question(q, (a) => { if (hidden) { rl._writeToOutput = (s) => rl.output.write(s); rl.output.write('\n'); } resolve(a.trim()); });
});

(async () => {
  const fullName = await ask('Full name: ');
  const username = await ask('Username: ');
  const email = v.normalizeEmail(await ask('Gmail address: '));
  const password = await ask('Password: ', true);
  const errors = v.validateRegistration({ fullName, username, email, password, confirm: password });
  if (errors.length) { console.error('\n' + errors.join('\n')); process.exit(1); }
  const hash = await bcrypt.hash(password, 12);
  await pool.query(
    "INSERT INTO users (full_name, username, email, email_canonical, password_hash, role, email_verified, approved) VALUES (?, ?, ?, ?, ?, 'WEBADMIN', 1, 1)",
    [fullName, username, email, v.canonicalGmail(email), hash]);
  console.log('\nWeb Admin account created. You can log in now.');
  rl.close();
  await pool.end();
})().catch((e) => { console.error(e.code === 'ER_DUP_ENTRY' ? 'That username or Gmail already exists.' : e); process.exit(1); });
