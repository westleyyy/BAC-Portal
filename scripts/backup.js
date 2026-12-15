// Saves the database and the uploads folder to BACKUP_DIR (default: a "backups" folder beside this project). Keeps the newest 14.
// Run it any time with: npm run backup. The portal also runs it once a day by itself (see lib/backup-schedule.js).
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const root = path.resolve(process.env.BACKUP_DIR || path.join(__dirname, '..', '..', 'backups'));
const uploads = path.resolve(process.env.UPLOAD_DIR || path.join(__dirname, '..', 'uploads'));

// mysqldump is often not on the PATH on Windows: look in the usual XAMPP and MySQL/MariaDB folders.
function findMysqldump() {
  if (process.env.MYSQLDUMP) return process.env.MYSQLDUMP;
  if (process.platform !== 'win32') return 'mysqldump';
  const dirs = ['C:\\xampp\\mysql\\bin'];
  for (const base of ['C:\\Program Files\\MySQL', 'C:\\Program Files\\MariaDB', 'C:\\Program Files (x86)\\MySQL']) {
    try { fs.readdirSync(base).forEach((d) => dirs.push(path.join(base, d, 'bin'))); } catch (e) { /* not installed */ }
  }
  try { fs.readdirSync('C:\\wamp64\\bin\\mysql').forEach((d) => dirs.push(path.join('C:\\wamp64\\bin\\mysql', d, 'bin'))); } catch (e) { /* not installed */ }
  const hit = dirs.map((d) => path.join(d, 'mysqldump.exe')).find((f) => fs.existsSync(f));
  return hit || 'mysqldump';
}

const out = path.join(root, 'backup-' + new Date().toISOString().replace(/[:.]/g, '-'));
fs.mkdirSync(out, { recursive: true });
try {
  execFileSync(findMysqldump(), [
    '-h', process.env.DB_HOST || 'localhost', '-P', process.env.DB_PORT || '3306', '-u', process.env.DB_USER || 'root',
    '--single-transaction', '--routines', '--result-file=' + path.join(out, 'database.sql'), process.env.DB_NAME || 'ba_portal',
  ], { env: { ...process.env, MYSQL_PWD: process.env.DB_PASSWORD || '' }, stdio: 'inherit' });
} catch (e) {
  fs.rmSync(out, { recursive: true, force: true });
  console.error('Backup failed: could not run mysqldump (' + (e.code || e.message) + ').');
  console.error('Set MYSQLDUMP in .env to its full path, for example MYSQLDUMP=C:\\xampp\\mysql\\bin\\mysqldump.exe');
  process.exit(1);
}
if (fs.existsSync(uploads)) fs.cpSync(uploads, path.join(out, 'uploads'), { recursive: true });
fs.readdirSync(root).filter((n) => n.startsWith('backup-')).sort().slice(0, -14)
  .forEach((n) => fs.rmSync(path.join(root, n), { recursive: true, force: true }));
console.log('Backup saved to ' + out);
