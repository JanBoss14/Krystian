import { SCHEMA } from './schema.js';
import { newToken } from './auth.js';

// Zakłada tabele przy pierwszym użyciu bazy.
export async function prepare(raw) {
  const ready = await raw.get(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'settings'`)
    && await raw.get(`SELECT 1 FROM settings WHERE key = 'version'`);
  if (ready) return;
  await raw.batch(SCHEMA.split(';').map(s => s.trim()).filter(Boolean).map(s => [s, []]));
  await raw.batch([['INSERT OR IGNORE INTO settings VALUES (?, ?)', ['salt_secret', newToken()]], ['INSERT OR IGNORE INTO settings VALUES (?, ?)', ['version', '1']]]);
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
