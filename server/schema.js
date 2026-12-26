export const SCHEMA = `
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
  CREATE INDEX IF NOT EXISTS logins_user ON logins(user_id, result, at);
  CREATE INDEX IF NOT EXISTS logins_ip ON logins(ip, at);
  CREATE INDEX IF NOT EXISTS logins_login ON logins(login, at);
  CREATE TABLE IF NOT EXISTS staff (
    user_id INTEGER PRIMARY KEY REFERENCES users(id),
    first_name TEXT NOT NULL,
    last_name TEXT NOT NULL,
    email TEXT NOT NULL DEFAULT '',
    pensum REAL
  );
  CREATE TABLE IF NOT EXISTS departments (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL UNIQUE COLLATE NOCASE,
    active INTEGER NOT NULL DEFAULT 1
  );
  CREATE TABLE IF NOT EXISTS approvers (
    user_id INTEGER NOT NULL REFERENCES users(id),
    department_id INTEGER NOT NULL REFERENCES departments(id),
    PRIMARY KEY (user_id, department_id)
  );
  CREATE TABLE IF NOT EXISTS approver_rules (
    login TEXT NOT NULL COLLATE NOCASE,
    department_id INTEGER NOT NULL REFERENCES departments(id),
    PRIMARY KEY (login, department_id)
  );
  CREATE TABLE IF NOT EXISTS closures (
    id INTEGER PRIMARY KEY,
    date_from TEXT NOT NULL,
    date_to TEXT NOT NULL,
    name TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS hours (
    user_id INTEGER NOT NULL REFERENCES users(id),
    date TEXT NOT NULL,
    department_id INTEGER NOT NULL REFERENCES departments(id),
    p REAL NOT NULL DEFAULT 0,
    d REAL NOT NULL DEFAULT 0,
    approved_by INTEGER REFERENCES users(id),
    approved_at INTEGER,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, date, department_id)
  );
  CREATE INDEX IF NOT EXISTS hours_date ON hours(date);
  CREATE TABLE IF NOT EXISTS corrections (
    id INTEGER PRIMARY KEY,
    at INTEGER NOT NULL,
    actor_id INTEGER NOT NULL REFERENCES users(id),
    user_id INTEGER NOT NULL REFERENCES users(id),
    date TEXT NOT NULL,
    department_id INTEGER NOT NULL REFERENCES departments(id),
    old_p REAL NOT NULL, old_d REAL NOT NULL, new_p REAL NOT NULL, new_d REAL NOT NULL
  );
  CREATE INDEX IF NOT EXISTS corrections_user ON corrections(user_id, date);
  CREATE TABLE IF NOT EXISTS audit (
    id INTEGER PRIMARY KEY,
    at INTEGER NOT NULL,
    actor_id INTEGER REFERENCES users(id),
    target_id INTEGER REFERENCES users(id),
    action TEXT NOT NULL,
    detail TEXT NOT NULL DEFAULT ''
  );
  CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  INSERT OR IGNORE INTO settings VALUES ('company', 'Nazwa szkoły');
`;
