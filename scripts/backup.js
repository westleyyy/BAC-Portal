// Saves the database and the uploads folder to BACKUP_DIR (default: ../backups). Keeps the newest 14.
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const root = path.resolve(process.env.BACKUP_DIR || path.join(__dirname, '..', '..', 'backups'));
const uploads = path.resolve(process.env.UPLOAD_DIR || path.join(__dirname, '..', 'uploads'));
const out = path.join(root, 'backup-' + new Date().toISOString().replace(/[:.]/g, '-'));
fs.mkdirSync(out, { recursive: true });
execFileSync(process.env.MYSQLDUMP || 'mysqldump', [
  '-h', process.env.DB_HOST || 'localhost', '-P', process.env.DB_PORT || '3306', '-u', process.env.DB_USER || 'root',
  '--single-transaction', '--result-file=' + path.join(out, 'database.sql'), process.env.DB_NAME || 'ba_portal',
], { env: { ...process.env, MYSQL_PWD: process.env.DB_PASSWORD || '' }, stdio: 'inherit' });
if (fs.existsSync(uploads)) fs.cpSync(uploads, path.join(out, 'uploads'), { recursive: true });
fs.readdirSync(root).filter((n) => n.startsWith('backup-')).sort().slice(0, -14)
  .forEach((n) => fs.rmSync(path.join(root, n), { recursive: true, force: true }));
console.log('Backup saved to ' + out);
