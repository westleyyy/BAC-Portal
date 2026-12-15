// Aging of released requests (runs inside the app every hour, so the app must be running, for example under pm2).
// A released request with no amount submitted is aged by 30 days, counted from the later of the release and the activity date
// (requests.aging_from, set when the budget is released):
//   - on day 15 the requester gets a warning in the bell and by e-mail (once);
//   - on day 30 the request is Closed: it stays visible and read-only, nobody can reopen it, and the JO budget is untouched.
// Once the requester submits an amount (liq_submitted_at is set) the request never closes, even if the amount is sent back.
const pool = require('../config/db');
const R = require('./requests');
const { sendNotice } = require('./mailer');

const HOUR = 60 * 60 * 1000;
const AGING_SQL = "r.status = 'RELEASED' AND r.liq_submitted_at IS NULL AND r.aging_from IS NOT NULL";
const link = (id) => (process.env.APP_URL ? `\n\nOpen it: ${process.env.APP_URL.replace(/\/$/, '')}/requests/${id}` : '\n\nOpen the request in the portal.');
const logErr = (what) => (e) => console.error(`${what} failed:`, e.code || '', String(e.message).split('\n')[0]);
const fmtDay = (d) => new Date(d).toLocaleDateString('en-PH', { timeZone: 'Asia/Manila', dateStyle: 'medium' });

async function warn() {
  const [rows] = await pool.query(
    `SELECT r.id, r.ref_no, r.total, r.requester_id, r.aging_from, u.email, u.full_name FROM requests r JOIN users u ON u.id = r.requester_id
     WHERE ${AGING_SQL} AND r.aging_warned = 0 AND r.aging_from <= NOW() - INTERVAL ${R.WARN_DAY} DAY AND r.aging_from > NOW() - INTERVAL ${R.AGING_DAYS} DAY`);
  for (const r of rows) {
    const [u] = await pool.query('UPDATE requests SET aging_warned = 1, updated_at = updated_at WHERE id = ? AND aging_warned = 0', [r.id]);
    if (u.affectedRows !== 1) continue;                    // another run already warned
    const ref = R.refNo(r);
    const closes = fmtDay(new Date(r.aging_from).getTime() + R.AGING_DAYS * 24 * HOUR);
    const subject = `Warning: submit the amount spent for ${ref} before ${closes}`;
    await pool.query('INSERT INTO notifications (user_id, request_id, message) VALUES (?, ?, ?)', [r.requester_id, r.id, subject.slice(0, 255)]).catch(logErr('Aging warning'));
    if (r.email) sendNotice(r.email, subject, [`Hi ${r.full_name},`, '', `${ref} (${R.money(r.total)}) has been waiting ${R.WARN_DAY} days for the amount spent (counted from the release, or the activity date if later).`,
      `Submit the amount spent and the receipts before ${closes}. After that the request is Closed and can no longer be liquidated.`].join('\n') + link(r.id)).catch(logErr('Aging warning e-mail'));
  }
  return rows.length;
}

async function close() {
  const [rows] = await pool.query(
    `SELECT r.id, r.ref_no, r.total, r.requester_id, u.email, u.full_name FROM requests r JOIN users u ON u.id = r.requester_id
     WHERE ${AGING_SQL} AND r.aging_from <= NOW() - INTERVAL ${R.AGING_DAYS} DAY`);
  if (!rows.length) return 0;
  const [fin] = await pool.query("SELECT id, email FROM users WHERE role = 'FIN' AND email_verified = 1 AND approved = 1 AND frozen = 0");
  let n = 0;
  for (const r of rows) {
    const c = await pool.getConnection();
    let closed = false;
    try {
      await c.beginTransaction();
      const [u] = await c.query(`UPDATE requests r SET r.status = 'CLOSED', r.return_remarks = NULL WHERE r.id = ? AND ${AGING_SQL}`, [r.id]);
      if (u.affectedRows === 1) {
        await c.query('INSERT INTO request_history (request_id, actor_id, action, remarks) VALUES (?, NULL, ?, ?)',
          [r.id, 'CLOSED', `Closed automatically: no amount spent was submitted within ${R.AGING_DAYS} days.`]);
        closed = true;
      }
      await c.commit();
    } catch (e) {
      await c.rollback().catch(() => {});
      logErr('Closing ' + r.id)(e);
    } finally { c.release(); }
    if (!closed) continue;
    n++;
    const ref = R.refNo(r);
    const people = [r.requester_id].concat(fin.map((f) => f.id));
    await pool.query('INSERT INTO notifications (user_id, request_id, message) VALUES ?', [people.map((id) => [id, r.id, `${ref} was closed: no amount spent was submitted within ${R.AGING_DAYS} days`])]).catch(logErr('Closing notice'));
    if (r.email) sendNotice(r.email, `${ref} was closed`, [`Hi ${r.full_name},`, '', `${ref} (${R.money(r.total)}) was closed because no amount spent was submitted within ${R.AGING_DAYS} days.`,
      'It stays visible in the portal but can no longer be liquidated. Contact Finance to settle the released money.'].join('\n') + link(r.id)).catch(logErr('Closing e-mail'));
    fin.filter((f) => f.email).forEach((f) => sendNotice(f.email, `${ref} was closed without liquidation`,
      [`${ref} (${R.money(r.total)}) from ${r.full_name} was closed: no amount spent was submitted within ${R.AGING_DAYS} days.`, 'Settle the released money outside the portal.'].join('\n') + link(r.id)).catch(logErr('Closing e-mail')));
  }
  return n;
}

async function run() {
  try {
    const warned = await warn();
    const closed = await close();
    if (warned || closed) console.log(`Aging check: ${warned} warning(s), ${closed} request(s) closed.`);
  } catch (e) { logErr('Aging check')(e); }
}

function start() { run(); setInterval(run, HOUR).unref(); }

module.exports = { start, run, warn, close };
