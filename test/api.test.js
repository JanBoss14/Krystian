import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from '../server/node.js';
import * as T from '../server/time.js';
import { storeKey } from '../server/auth.js';
import { deriveKey, newCredentials } from '../public/password.js';

const PASS = 'zielona-herbata-7', CODE = 'kod-startowy-1';
const cred = await newCredentials(PASS), WRONG = 'x'.repeat(43);

async function setup(t, seed = true) {
  const app = await createServer({ dbFile: ':memory:', setupCode: CODE });
  await new Promise(r => app.server.listen(0, r));
  t.after(() => app.close());
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const client = () => {
    let cookie = '';
    return async (method, path, body) => {
      const r = await fetch(base + '/api' + path, { method, headers: { cookie, 'content-type': 'application/json' }, body: method === 'GET' ? undefined : JSON.stringify(body || {}) });
      const set = r.headers.get('set-cookie');
      if (set) cookie = set.split(';')[0];
      const raw = await r.text();
      return { status: r.status, data: r.headers.get('content-type').includes('json') ? JSON.parse(raw) : raw };
    };
  };
  const hash = await storeKey(cred.salt, cred.key);
  if (seed) app.db.run(`INSERT INTO users (login,name,role,start_date,pass_hash,must_change,created_at) VALUES ('admin','Administrator','admin',?,?,0,0)`, T.today(), hash);
  const add = (login, role = 'pracownik') => Number(app.db.run(`INSERT INTO users (login,name,role,start_date,pass_hash,must_change,created_at) VALUES (?,?,?,'2024-01-01',?,0,0)`, login, login, role, hash).lastInsertRowid);
  const as = async login => { const c = client(); assert.equal((await c('POST', '/login', { login, key: cred.key })).status, 200); return c; };
  return { app, client, add, as, base };
}
const work = (date, start = '08:00', end = '16:00', x = {}) => ({ kind: 'praca', date, start, end, ...x });

test('kalendarz: święta i norma miesięczna', () => {
  assert.equal(T.holiday('2026-04-05'), 'Wielkanoc');
  assert.equal(T.holiday('2026-06-04'), 'Boże Ciało');
  assert.equal(T.holiday('2024-12-24'), null);
  assert.equal(T.holiday('2025-12-24'), 'Wigilia');
  assert.equal(T.monthNorm('2026-12', 480) / 60, 160); // 23 dni robocze, wolne czw., pt. i sob.
  assert.equal(T.monthNorm('2026-08', 480) / 60, 160); // 15 sierpnia w sobotę
  assert.equal(T.monthNorm('2026-11', 480) / 60, 160); // 1 listopada w niedzielę nie obniża
});

test('zmiana czasu wpływa na długość nocnej zmiany', () => {
  const h = (d) => { const [a, b] = T.span(d, '22:00', '06:00'); return (b - a) / 36e5; };
  assert.equal(h('2026-03-28'), 7);
  assert.equal(h('2026-10-24'), 9);
  assert.equal(h('2026-10-20'), 8);
});

test('strefa firmy nie zależy od strefy serwera', () => {
  assert.equal(new Date(T.at('2026-07-01', '08:00')).toISOString(), '2026-07-01T06:00:00.000Z');
  assert.equal(new Date(T.at('2026-12-01', '08:00')).toISOString(), '2026-12-01T07:00:00.000Z');
  assert.equal(new Date(T.at('2026-10-25', '02:30')).toISOString(), '2026-10-25T00:30:00.000Z');
  assert.equal(new Date(T.at('2026-10-25', '03:00')).toISOString(), '2026-10-25T02:00:00.000Z');
  assert.equal(T.dateOf(Date.UTC(2026, 6, 1, 22, 30)), '2026-07-02');
  assert.equal(T.timeOf(Date.UTC(2026, 6, 1, 22, 0)), '00:00');
});

test('blokada natychmiast kończy sesję i uniemożliwia logowanie', async t => {
  const { client, add, as } = await setup(t);
  const id = add('anna'), admin = await as('admin'), anna = await as('anna');
  assert.equal((await admin('POST', `/admin/users/${id}/block`, {})).status, 400, 'powód jest wymagany');
  assert.equal((await admin('POST', `/admin/users/${id}/block`, { reason: 'Koniec umowy' })).status, 200);
  assert.equal((await anna('GET', '/me')).status, 401);
  const c = client();
  assert.equal((await c('POST', '/login', { login: 'anna', key: cred.key })).status, 403);
  assert.equal((await c('POST', '/login', { login: 'anna', key: WRONG })).status, 401, 'blokady nie widać bez hasła');
  const log = (await admin('GET', `/admin/logins?user=${id}`)).data;
  assert.deepEqual(log.rows.map(r => r.result), ['wrong', 'blocked', 'ok']);
  await admin('POST', `/admin/users/${id}/unblock`);
  assert.equal((await c('POST', '/login', { login: 'ANNA', key: cred.key })).status, 200);
});

test('uprawnienia', async t => {
  const { client, add, as } = await setup(t);
  const a = add('anna'); add('piotr');
  const anna = await as('anna'), piotr = await as('piotr'), admin = await as('admin');
  for (const p of ['/admin/users', '/admin/logins', '/admin/logins/csv', '/admin/audit', '/admin/team/2026-11', '/admin/month/2026-11/csv'])
    assert.equal((await anna('GET', p)).status, 403, p);
  assert.equal((await client()('GET', '/month/2026-11')).status, 401);
  assert.equal((await piotr('GET', `/month/2026-11?user=${a}`)).status, 403);
  await anna('POST', '/entries', work('2026-11-02'));
  const id = (await anna('GET', '/month/2026-11')).data.days[1].entries[0].id;
  assert.equal((await piotr('PUT', `/entries/${id}`, work('2026-11-02'))).status, 404);
  assert.equal((await piotr('DELETE', `/entries/${id}`)).status, 404);
  assert.equal((await piotr('POST', '/entries', { ...work('2026-11-03'), user: a })).status, 403);
  assert.equal((await admin('POST', '/admin/users/1/block', { reason: 'x' })).status, 409, 'nie własne konto');
});

test('limit prób logowania', async t => {
  const { client, add } = await setup(t);
  add('anna');
  const c = client();
  const all = await Promise.all(Array.from({ length: 9 }, () => c('POST', '/login', { login: 'anna', key: WRONG })));
  assert.equal(all.filter(r => r.status === 401).length, 5);
  assert.equal(all.filter(r => r.status === 429).length, 4);
  assert.equal((await c('POST', '/login', { login: 'anna', key: cred.key })).status, 429);
  assert.equal((await c('POST', '/login', { login: 'admin', key: cred.key })).status, 200, 'inne konto działa');
});

test('nowe konto musi zmienić hasło tymczasowe', async t => {
  const { client, as } = await setup(t);
  const admin = await as('admin'), temp = await newCredentials('tymczasowe-1');
  await admin('POST', '/admin/users', { login: 'ewa.nowak', name: 'Ewa Nowak', role: 'pracownik', daily_norm: 480, start_date: '2026-01-01', ...temp });
  const ewa = client();
  const { salt } = (await ewa('GET', '/salt?login=EWA.nowak')).data;
  assert.equal(salt, temp.salt);
  assert.equal((await ewa('POST', '/login', { login: 'ewa.nowak', key: await deriveKey('tymczasowe-1', salt) })).data.must_change, true);
  assert.equal((await ewa('GET', '/month/2026-11')).status, 403);
  assert.equal((await ewa('POST', '/password', { current: WRONG, ...cred })).status, 400);
  assert.equal((await ewa('POST', '/password', { current: temp.key, salt: 'x', key: cred.key })).status, 400);
  assert.equal((await ewa('POST', '/password', { current: temp.key, ...cred })).status, 200);
  assert.equal((await ewa('GET', '/month/2026-11')).status, 200);
});

test('sól nie zdradza, które konta istnieją', async t => {
  const { client } = await setup(t), c = client(), salt = async l => (await c('GET', `/salt?login=${l}`)).data.salt;
  assert.equal(await salt('nikt'), await salt('NIKT'));
  assert.notEqual(await salt('nikt'), await salt('inny'));
  assert.equal((await salt('nikt')).length, (await salt('admin')).length);
});

test('pierwsze uruchomienie wymaga kodu i działa tylko raz', async t => {
  const { client } = await setup(t, false), c = client(), who = { name: 'Szef', company: 'Firma', ...cred };
  assert.equal((await c('GET', '/info')).data.setup, true);
  assert.equal((await c('POST', '/setup', { ...who, code: 'zly' })).status, 401);
  assert.equal((await c('POST', '/setup', { ...who, code: CODE })).status, 200);
  assert.equal((await c('GET', '/admin/users')).status, 200);
  assert.equal((await client()('POST', '/setup', { ...who, code: CODE })).status, 409);
  assert.equal((await c('GET', '/info')).data.setup, false);
});

test('jednoczesne odbicia i wpisy nie tworzą duplikatów', async t => {
  const { app, add, as } = await setup(t);
  add('anna');
  const anna = await as('anna'), many = f => Promise.all(Array.from({ length: 6 }, f)).then(r => r.filter(x => x.status === 200).length);
  assert.equal(await many(() => anna('POST', '/punch', { action: 'in' })), 1);
  assert.equal(await many(() => anna('POST', '/entries', work('2026-11-02'))), 1);
  assert.equal(await many(() => anna('POST', '/entries', { kind: 'urlop', date: '2026-11-03' })), 1);
  assert.equal(app.db.get('SELECT COUNT(*) n FROM entries').n, 3);
});

test('wpisy: nakładanie, noc, przerwa, odpoczynek, nieobecność', async t => {
  const { add, as } = await setup(t);
  add('anna');
  const anna = await as('anna');
  assert.equal((await anna('POST', '/entries', work('2026-11-02', '14:00', '22:30', { break_min: 30 }))).status, 200);
  assert.equal((await anna('POST', '/entries', work('2026-11-02', '22:00', '23:00'))).status, 409);
  assert.equal((await anna('POST', '/entries', work('2026-11-03', '08:00', '17:00'))).status, 200);
  assert.equal((await anna('POST', '/entries', work('2026-11-04', '22:00', '06:00'))).status, 200);
  assert.equal((await anna('POST', '/entries', work('2026-11-05', '05:00', '07:00'))).status, 409, 'nakłada się na noc');
  assert.equal((await anna('POST', '/entries', work('2026-11-06', '08:00', '08:00'))).status, 400);
  assert.equal((await anna('POST', '/entries', work('2026-11-06', '08:00', '09:00', { break_min: 60 }))).status, 400);
  assert.equal((await anna('POST', '/entries', work('2026-02-31'))).status, 400);
  assert.equal((await anna('POST', '/entries', work(T.addDays(T.today(), 1)))).status, 400);
  const abs = await anna('POST', '/entries', { kind: 'urlop', date: '2026-11-09', until: '2026-11-13' });
  assert.equal(abs.data.count, 4, 'bez 11 listopada');
  assert.equal((await anna('POST', '/entries', { kind: 'urlop', date: '2026-11-10' })).status, 409);
  const m = (await anna('GET', '/month/2026-11')).data;
  assert.equal(m.days[1].worked, 480);
  assert.equal(m.days[2].over, 60);
  assert.match(m.days[2].warnings[0], /11 h/);
  assert.equal(m.summary.nominal, 9600);
  assert.equal(m.summary.norm, 9600 - 4 * 480);
  assert.equal(m.summary.balance, 480 + 540 + 480 - m.summary.norm);
});

test('obieg karty: wysłanie, zwrot, zatwierdzenie', async t => {
  const { add, as } = await setup(t);
  const id = add('anna'); add('szef', 'admin');
  const anna = await as('anna'), admin = await as('admin');
  assert.equal((await anna('POST', '/month/2026-11/submit')).status, 400, 'pusta');
  await anna('POST', '/entries', work('2026-11-02'));
  assert.equal((await anna('POST', '/month/2026-11/submit')).status, 200);
  assert.equal((await anna('POST', '/entries', work('2026-11-03'))).status, 409);
  assert.equal((await admin('POST', '/admin/month/2026-11', { user: id, action: 'return', comment: '' })).status, 400);
  await admin('POST', '/admin/month/2026-11', { user: id, action: 'return', comment: 'Brakuje 3 listopada' });
  assert.equal((await anna('POST', '/entries', work('2026-11-03'))).status, 200);
  await anna('POST', '/month/2026-11/submit');
  assert.equal((await admin('POST', '/admin/month/2026-11', { user: id, action: 'approve' })).status, 200);
  assert.equal((await admin('POST', '/entries', { ...work('2026-11-04'), user: id })).status, 409, 'zatwierdzonej nikt nie zmienia');
  await admin('POST', '/entries', work('2026-11-02'));
  const own = await admin('POST', '/entries', work(T.today(), '00:00', '00:01'));
  assert.equal(own.status, 200);
  await admin('POST', `/month/${T.today().slice(0, 7)}/submit`);
  assert.equal((await admin('POST', `/admin/month/${T.today().slice(0, 7)}`, { user: 1, action: 'approve' })).status, 403, 'nie własną');
});

test('odbicie wejścia i wyjścia', async t => {
  const { app, add, as } = await setup(t);
  const id = add('anna'), anna = await as('anna');
  assert.equal((await anna('POST', '/punch', { action: 'out' })).status, 409);
  assert.equal((await anna('POST', '/punch', { action: 'in' })).status, 200);
  assert.equal((await anna('POST', '/punch', { action: 'in' })).status, 409);
  assert.equal((await anna('POST', '/punch', { action: 'out' })).status, 400);
  const shift = h => app.db.run('UPDATE entries SET start_ts = start_ts - ? WHERE user_id = ?', h * 36e5, id);
  shift(2);
  assert.equal((await anna('POST', '/punch', { action: 'out' })).status, 200);
  assert.equal(app.db.get('SELECT minutes FROM entries WHERE user_id = ?', id).minutes >= 120, true);
});

test('eksport nie wykonuje formuł, żądania z obcych stron są odrzucane', async t => {
  const { add, as, base } = await setup(t);
  add('anna');
  const anna = await as('anna'), admin = await as('admin');
  await anna('POST', '/entries', work('2026-11-02', '08:00', '16:30', { note: '=1+1' }));
  const { data } = await admin('GET', '/admin/month/2026-11/csv');
  assert.match(data, /"'=1\+1"/);
  assert.match(data, /"8,5"/);
  assert.equal((await fetch(base + '/api/login', { method: 'POST', body: '{}' })).status, 415);
  assert.equal((await fetch(base + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json', 'sec-fetch-site': 'cross-site' }, body: '{}' })).status, 403);
  assert.equal((await fetch(base + '/../server/app.js')).status, 404);
});
