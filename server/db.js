import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export function openDb(file) {
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 3000;
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY,
      login TEXT NOT NULL UNIQUE COLLATE NOCASE,
      name TEXT NOT NULL,
      position TEXT NOT NULL DEFAULT '',
      role TEXT NOT NULL CHECK (role IN ('pracownik','admin')),
      daily_norm INTEGER NOT NULL DEFAULT 480,
      start_date TEXT NOT NULL,
      pass_hash TEXT NOT NULL,
      must_change INTEGER NOT NULL DEFAULT 1,
      blocked_at INTEGER,
      blocked_reason TEXT,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sessions (
      id INTEGER PRIMARY KEY,
      token_hash TEXT NOT NULL UNIQUE,
      user_id INTEGER NOT NULL REFERENCES users(id),
      created_at INTEGER NOT NULL,
      seen_at INTEGER NOT NULL,
      ip TEXT NOT NULL,
      ua TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS logins (
      id INTEGER PRIMARY KEY,
      at INTEGER NOT NULL,
      user_id INTEGER REFERENCES users(id),
      login TEXT NOT NULL,
      result TEXT NOT NULL,
      ip TEXT NOT NULL,
      ua TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS logins_at ON logins(at);
    CREATE TABLE IF NOT EXISTS projects (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL UNIQUE COLLATE NOCASE,
      active INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE IF NOT EXISTS entries (
      id INTEGER PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id),
      date TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('praca','urlop','chorobowe','inna')),
      start TEXT, end TEXT,
      start_ts INTEGER, end_ts INTEGER,
      break_min INTEGER NOT NULL DEFAULT 0,
      minutes INTEGER NOT NULL DEFAULT 0,
      project_id INTEGER REFERENCES projects(id),
      note TEXT NOT NULL DEFAULT '',
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS entries_user_date ON entries(user_id, date);
    CREATE TABLE IF NOT EXISTS months (
      user_id INTEGER NOT NULL REFERENCES users(id),
      month TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('open','submitted','approved','returned')),
      comment TEXT NOT NULL DEFAULT '',
      changed_at INTEGER NOT NULL,
      changed_by INTEGER NOT NULL REFERENCES users(id),
      PRIMARY KEY (user_id, month)
    );
    CREATE TABLE IF NOT EXISTS audit (
      id INTEGER PRIMARY KEY,
      at INTEGER NOT NULL,
      actor_id INTEGER REFERENCES users(id),
      target_id INTEGER REFERENCES users(id),
      action TEXT NOT NULL,
      detail TEXT NOT NULL DEFAULT ''
    );
    CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    INSERT OR IGNORE INTO settings VALUES ('company', 'Nazwa firmy');
  `);
  const cache = new Map();
  const q = sql => {
    if (!cache.has(sql)) cache.set(sql, db.prepare(sql));
    return cache.get(sql);
  };
  return {
    get: (sql, ...a) => q(sql).get(...a),
    all: (sql, ...a) => q(sql).all(...a),
    run: (sql, ...a) => q(sql).run(...a),
    // Tylko dla kodu synchronicznego.
    tx(fn) {
      db.exec('BEGIN IMMEDIATE');
      try { const r = fn(); db.exec('COMMIT'); return r; }
      catch (e) { db.exec('ROLLBACK'); throw e; }
    },
    close: () => db.close(),
  };
}
