// Renames saved JB and BR reference numbers to JV. Safe to run again.
require('dotenv').config();
const pool = require('../config/db');

(async () => {
  const [r] = await pool.query(
    "UPDATE requests SET ref_no = CONCAT('JV', SUBSTRING(ref_no, 3)), updated_at = updated_at WHERE ref_no LIKE 'JB %' OR ref_no LIKE 'BR-%'");
  console.log(`${r.affectedRows} reference number(s) renamed to JV.`);
  await pool.end();
})().catch((e) => { console.error(e.message); process.exit(1); });
