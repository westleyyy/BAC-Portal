const pool = require('../config/db');

const DAYS = Number(process.env.LIQUIDATION_DAYS) || 7;
// Released budgets whose liquidation (amount spent and receipts) was still not submitted after DAYS days.
// Requests whose liquidation Finance sent back are back in RELEASED, so they count too.
const OVERDUE_SQL = `FROM requests r JOIN users u ON u.id = r.requester_id
  JOIN (SELECT request_id, MAX(created_at) AS released_at FROM request_history WHERE action = 'RELEASED' GROUP BY request_id) h ON h.request_id = r.id
  WHERE r.status = 'RELEASED' AND h.released_at < NOW() - INTERVAL ${Math.floor(DAYS)} DAY`;

// One bell reminder per request per day, to the requester and, when someone else was picked, to the assigned liquidator too.
const remind = () => pool.query(
  `INSERT INTO notifications (user_id, request_id, message)
   SELECT p.user_id, p.id, p.message FROM (
     SELECT r.requester_id AS user_id, r.id, CONCAT('Reminder: submit the liquidation and receipts for ', COALESCE(r.ref_no, r.id)) AS message ${OVERDUE_SQL}
     UNION
     SELECT r.liquidator_id, r.id, CONCAT('Reminder: submit the liquidation and receipts for ', COALESCE(r.ref_no, r.id)) ${OVERDUE_SQL} AND r.liquidator_id IS NOT NULL
   ) p
   WHERE NOT EXISTS (SELECT 1 FROM notifications n WHERE n.request_id = p.id AND n.user_id = p.user_id AND n.message LIKE 'Reminder: submit%' AND DATE(n.created_at) = CURDATE())`)
  .catch((e) => console.error('Reminders failed:', e.message));

function start() { remind(); setInterval(remind, 60 * 60 * 1000).unref(); }

module.exports = { DAYS, OVERDUE_SQL, start };
