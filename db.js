// ============================================================
//  db.js — SQLite Database Setup
//  Creates tables for orders on first run
// ============================================================

const Database = require('better-sqlite3');
const path = require('path');

// Database file will be created in /data folder
const DB_PATH = path.join(__dirname, 'data', 'orders.db');

// Ensure data directory exists
const fs = require('fs');
if (!fs.existsSync(path.join(__dirname, 'data'))) {
  fs.mkdirSync(path.join(__dirname, 'data'));
}

const db = new Database(DB_PATH);

// Enable WAL mode for better performance
db.pragma('journal_mode = WAL');

// -----------------------------------------------
// CREATE TABLES
// -----------------------------------------------
db.exec(`
  CREATE TABLE IF NOT EXISTS orders (
    id            TEXT PRIMARY KEY,           -- UUID order ID
    customer_name TEXT NOT NULL,
    customer_phone TEXT NOT NULL,
    customer_email TEXT,
    service_name  TEXT NOT NULL,              -- e.g. "MOFA Apostille Service"
    service_detail TEXT,                      -- e.g. "1 Document"
    quantity      INTEGER DEFAULT 1,
    unit_price    REAL NOT NULL,              -- price per unit in PKR
    total_amount  REAL NOT NULL,              -- total in PKR
    payment_status TEXT DEFAULT 'pending',    -- pending | paid | failed | refunded
    payment_method TEXT DEFAULT 'jazzcash',   -- jazzcash | manual
    transaction_id TEXT,                      -- JazzCash transaction ID
    jazzcash_ref  TEXT,                       -- JazzCash reference number
    notes         TEXT,                       -- customer notes
    created_at    TEXT DEFAULT (datetime('now')),
    updated_at    TEXT DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS webhooks_log (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    order_id    TEXT,
    payload     TEXT,                          -- raw JSON from JazzCash
    status      TEXT,
    received_at TEXT DEFAULT (datetime('now'))
  );
`);

console.log('✅ Database initialized at:', DB_PATH);

module.exports = db;
