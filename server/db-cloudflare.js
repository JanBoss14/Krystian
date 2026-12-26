import { SCHEMA } from './schema.js';

// Ten sam interfejs na bazie SQLite wbudowanej w Durable Object.
export function openDb(storage) {
  const { sql } = storage;
  sql.exec(SCHEMA);
  const all = (q, ...a) => sql.exec(q, ...a).toArray();
  return {
    all,
    get: (q, ...a) => all(q, ...a)[0],
    run(q, ...a) {
      sql.exec(q, ...a).toArray();
      return sql.exec('SELECT changes() changes, last_insert_rowid() lastInsertRowid').one();
    },
    tx: fn => storage.transactionSync(fn),
    close() {},
  };
}
