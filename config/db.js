const mysql = require('mysql2/promise');

const dbOptions = {
  host: process.env.DB_HOST || 'localhost',
  port: Number(process.env.DB_PORT) || 3306,
  user: process.env.DB_USER || 'root',
  password: process.env.DB_PASSWORD || '',
  database: process.env.DB_NAME || 'ba_portal',
};

const pool = mysql.createPool({ ...dbOptions, waitForConnections: true, connectionLimit: 10, charset: 'utf8mb4' });

module.exports = pool;
module.exports.dbOptions = dbOptions;
