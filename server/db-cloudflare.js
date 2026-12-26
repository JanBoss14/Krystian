// Baza SQLite wbudowana w Durable Object (wdrożenie przez wrangler).
export function durable(storage) {
  const { sql } = storage;
  const all = (q, ...a) => sql.exec(q, ...a).toArray();
  return {
    all,
    get: (q, ...a) => all(q, ...a)[0],
    run(q, ...a) {
      all(q, ...a);
      return sql.exec('SELECT changes() changes, last_insert_rowid() lastInsertRowid').one();
    },
    batch: list => storage.transactionSync(() => { for (const [q, a] of list) all(q, ...a); }),
  };
}

// Baza D1 (paczka wrzucana ręcznie w panelu Cloudflare).
export function d1(db) {
  const st = (q, a) => a.length ? db.prepare(q).bind(...a) : db.prepare(q);
  return {
    all: async (q, ...a) => (await st(q, a).all()).results,
    get: (q, ...a) => st(q, a).first(),
    async run(q, ...a) {
      const { meta } = await st(q, a).run();
      return { changes: meta.changes, lastInsertRowid: meta.last_row_id };
    },
    batch: list => db.batch(list.map(([q, a]) => st(q, a))),
  };
}
