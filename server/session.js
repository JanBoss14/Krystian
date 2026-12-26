import { SCHEMA } from './schema.js';
import { CLOSURES, DEPARTMENTS } from './defaults.js';
import { newToken } from './auth.js';

const SCHEMA_VERSION = '2';

// Zakłada tabele przy pierwszym użyciu bazy i dokłada nowe po aktualizacji.
export async function prepare(raw) {
  const exists = await raw.get(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'settings'`);
  if (exists && (await raw.get(`SELECT value FROM settings WHERE key = 'schema'`))?.value === SCHEMA_VERSION) return;
  await raw.batch(SCHEMA.split(';').map(s => s.trim()).filter(Boolean).map(s => [s, []]));
  await raw.batch([
    [`INSERT OR IGNORE INTO settings VALUES ('salt_secret', ?), ('version', '1')`, [newToken()]],
    [`INSERT INTO settings VALUES ('schema', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value`, [SCHEMA_VERSION]],
    [`UPDATE settings SET value = 'Nazwa szkoły' WHERE key = 'company' AND value = 'Nazwa firmy'`, []],
    ['INSERT OR IGNORE INTO departments (name) SELECT value FROM json_each(?)', [JSON.stringify(DEPARTMENTS)]],
    [`INSERT INTO closures (date_from,date_to,name) SELECT json_extract(value,'$[0]'), json_extract(value,'$[1]'), json_extract(value,'$[2]') FROM json_each(?) WHERE NOT EXISTS (SELECT 1 FROM closures)`, [JSON.stringify(CLOSURES)]],
  ]);
}

// Reguły „kto akceptuje” czekają, aż pojawi się konto o danym loginie, i działają raz.
export const APPLY_RULES = [
  'INSERT OR IGNORE INTO approvers SELECT u.id, r.department_id FROM approver_rules r JOIN users u ON u.login = r.login',
  'DELETE FROM approver_rules WHERE login IN (SELECT login FROM users)',
];
export async function presetApprovers(raw, rules) {
  const text = JSON.stringify(rules);
  if ((await raw.get(`SELECT value FROM settings WHERE key = 'package_rules'`))?.value === text) return;
  await raw.batch([
    [`INSERT OR IGNORE INTO approver_rules SELECT r.key, d.id FROM json_each(?) r JOIN departments d ON r.value = '*' OR (r.type = 'array' AND d.name IN (SELECT value FROM json_each(r.value)))`, [text]],
    ...APPLY_RULES.map(q => [q, []]),
    [`INSERT INTO settings VALUES ('package_rules', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value`, [text]],
  ]);
}

// Konto administratora z hasłem ustalonym przy budowaniu paczki (tylko skrót).
// Każda paczka ustawia je raz, także gdy konto admin już istnieje, więc nowa paczka
// służy też do odzyskania dostępu. Późniejszej zmiany hasła w panelu nie cofa.
export async function presetAdmin(raw, stored, date) {
  if ((await raw.get(`SELECT value FROM settings WHERE key = 'package_admin'`))?.value === stored) return;
  const now = Date.now();
  await raw.batch([
    [`INSERT INTO users (login,name,role,start_date,pass_hash,must_change,created_at) VALUES ('admin','Administrator','admin',?,?,0,?)
      ON CONFLICT (login) DO UPDATE SET pass_hash = excluded.pass_hash, role = 'admin', must_change = 0, blocked_at = NULL, blocked_reason = NULL`, [date, stored, now]],
    [`DELETE FROM sessions WHERE user_id = (SELECT id FROM users WHERE login = 'admin')`, []],
    [`DELETE FROM logins WHERE login = 'admin' AND result IN ('wrong','throttled')`, []],
    [`INSERT INTO audit (at,target_id,action) SELECT ?, id, 'Hasło administratora ustawione z paczki' FROM users WHERE login = 'admin'`, [now]],
    [`INSERT INTO settings VALUES ('package_admin', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value`, [stored]],
  ]);
}

// Dostęp do bazy na czas jednego żądania. W tx() zapisy czekają do końca i trafiają
// do bazy razem, tylko jeśli nikt w międzyczasie niczego nie zmienił. W przeciwnym
// razie całość liczy się od nowa. Odczyty w tx() nie widzą własnych zapisów.
export function openSession(raw) {
  let pending = null;
  const version = async () => (await raw.get(`SELECT value FROM settings WHERE key = 'version'`)).value;
  return {
    get: (q, ...a) => raw.get(q, ...a),
    all: (q, ...a) => raw.all(q, ...a),
    async run(q, ...a) {
      if (pending) { pending.push([q, a]); return null; }
      return raw.run(q, ...a);
    },
    async tx(fn) {
      for (let attempt = 0; ; attempt++) {
        const seen = await version();
        pending = [];
        let writes, result;
        try { result = await fn(); writes = pending; } finally { pending = null; }
        if (!writes.length) return result;
        try {
          // Przy innej wersji wartość byłaby NULL, co baza odrzuca razem z całą paczką.
          await raw.batch([[`UPDATE settings SET value = CASE WHEN value = ? THEN ? ELSE NULL END WHERE key = 'version'`, [seen, String(Number(seen) + 1)]], ...writes]);
          return result;
        } catch (e) {
          if (attempt >= 7 || await version() === seen) throw e;
          await new Promise(r => setTimeout(r, Math.random() * 40 * (attempt + 1)));
        }
      }
    },
  };
}
