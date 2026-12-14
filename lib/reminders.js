const pool = require('../config/db');

const DAYS = Number(process.env.LIQUIDATION_DAYS) || 7;
// Released budgets that are still not liquidated after DAYS days.
const OVERDUE_SQL = `FROM requests r JOIN users u ON u.id = r.requester_id
  JOIN (SELECT request_id, MAX(created_at) AS released_at FROM request_history WHERE action = 'RELEASED' GROUP BY request_id) h ON h.request_id = r.id
  WHERE r.status = 'RELEASED' AND h.released_at < NOW() - INTERVAL ${Math.floor(DAYS)} DAY`;

// One bell reminder per request per day.
const remind = () => pool.query(
  `INSERT INTO notifications (user_id, request_id, message)
   SELECT r.requester_id, r.id, CONCAT('Reminder: submit receipts to Finance for ', COALESCE(r.ref_no, r.id)) ${OVERDUE_SQL}
   AND NOT EXISTS (SELECT 1 FROM notifications n WHERE n.request_id = r.id AND n.message LIKE 'Reminder: submit receipts%' AND DATE(n.created_at) = CURDATE())`)
  .catch((e) => console.error('Reminders failed:', e.message));

function start() { remind(); setInterval(remind, 60 * 60 * 1000).unref(); }

module.exports = { DAYS, OVERDUE_SQL, start };
