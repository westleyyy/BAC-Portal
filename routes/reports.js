const express = require('express');
const pool = require('../config/db');
const R = require('../lib/requests');
const { DAYS, OVERDUE_SQL } = require('../lib/reminders');
const { wrap, requireLogin, requireRole } = require('../middleware/security');

const router = express.Router();
router.use(requireLogin, requireRole('FIN', 'ADMIN', 'GM'));
const done = R.DONE.map((s) => `'${s}'`).join(',');

router.get('/', wrap(async (req, res) => {
  const [spending] = await pool.query(
    `SELECT jo_no, MAX(project_name) AS project_name,
       SUM(total) AS released, SUM(COALESCE(liquidated_amount, 0)) AS liquidated,
       SUM(IF(status = 'RELEASED', total, 0)) AS waiting, SUM(GREATEST(COALESCE(balance, 0), 0)) AS unspent
     FROM requests WHERE status IN (${done}) GROUP BY jo_no ORDER BY jo_no`);
  const [overdue] = await pool.query(`SELECT r.id, r.ref_no, r.total, u.full_name, h.released_at ${OVERDUE_SQL} ORDER BY h.released_at`);
  const [jos] = await pool.query("SELECT jo_no, MAX(project_name) AS project_name FROM requests WHERE jo_no <> '' GROUP BY jo_no ORDER BY jo_no");
  res.render('reports', { spending, overdue, jos, DAYS });
}));

// Text that starts like a formula is quoted so Excel does not run it.
const cell = (v) => {
  let s = String(v == null ? '' : v);
  if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return '"' + s.replace(/"/g, '""') + '"';
};

router.get('/export.csv', wrap(async (req, res) => {
  const q = req.query, conds = [], params = [];
  const add = (sql, v) => { conds.push(sql); params.push(v); };
  const isDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(v || '');
  if (isDate(q.from)) add('r.created_at >= ?', q.from);
  if (isDate(q.to)) add('r.created_at < DATE_ADD(?, INTERVAL 1 DAY)', q.to);
  // Every ticked JO No. goes into the same file. None ticked means all of them.
  const picked = new URL(req.originalUrl, 'http://localhost').searchParams.getAll('jo');
  if (picked.length) add('r.jo_no IN (?)', picked);
  if (q.ag) add('u.ag_no = ?', Number(q.ag));
  if (q.status) add('r.status = ?', String(q.status));
  const [rows] = await pool.query(
    `SELECT r.*, u.full_name, u.ag_no FROM requests r JOIN users u ON u.id = r.requester_id
     ${conds.length ? 'WHERE ' + conds.join(' AND ') : ''} ORDER BY r.jo_no, r.id`, params);
  const lines = [['Reference', 'Date', 'Type', 'JO No.', 'Project', 'Requester', 'AG', 'Purpose', 'Amount', 'Status', 'Liquidated', 'Balance']]
    .concat(rows.map((r) => [R.refNo(r), R.fmtDate(r.created_at), r.request_type, r.jo_no, r.project_name, r.full_name, r.ag_no, r.purpose,
      Number(r.total), R.STATUS[r.status], r.liquidated_amount == null ? '' : Number(r.liquidated_amount), r.balance == null ? '' : Number(r.balance)]));
  res.attachment('requests.csv').send('\uFEFF' + lines.map((l) => l.map(cell).join(',')).join('\r\n'));
}));

module.exports = router;
