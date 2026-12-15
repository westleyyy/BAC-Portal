// Daily automatic backup while the portal runs: once an hour it checks the newest backup and,
// if it is more than a day old (or there is none), runs scripts/backup.js. Turn it off with BACKUP_DAILY=0 in .env.
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

const root = path.resolve(process.env.BACKUP_DIR || path.join(__dirname, '..', '..', 'backups'));
const DAY = 24 * 60 * 60 * 1000;
let running = false;

function newestBackupTime() {
  try {
    return fs.readdirSync(root).filter((n) => n.startsWith('backup-'))
      .map((n) => fs.statSync(path.join(root, n)).mtimeMs).reduce((a, b) => Math.max(a, b), 0);
  } catch (e) { return 0; }
}

function check() {
  if (running || Date.now() - newestBackupTime() < DAY) return;
  running = true;
  execFile(process.execPath, [path.join(__dirname, '..', 'scripts', 'backup.js')], { windowsHide: true }, (err, stdout, stderr) => {
    running = false;
    if (err) console.error('Daily backup failed:', String(stderr || err.message).trim().split('\n').slice(-2).join(' '));
    else console.log(String(stdout).trim());
  });
}

function start() {
  if (process.env.BACKUP_DAILY === '0') return;
  setTimeout(check, 60 * 1000).unref();          // a minute after start, then every hour
  setInterval(check, 60 * 60 * 1000).unref();
}

module.exports = { start };
