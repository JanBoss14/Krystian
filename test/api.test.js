import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from '../server/node.js';
import * as T from '../server/time.js';
import { openDb } from '../server/db-node.js';
import { prepare, presetAdmin, presetApprovers } from '../server/session.js';
import { storeKey } from '../server/auth.js';
import { deriveKey, newCredentials } from '../public/password.js';
import { monthWeeks, totals } from '../public/calendar.js';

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
const cell = (date, department_id, p, d, was = [0, 0]) => ({ date, department_id, p, d, was });
const T1 = 1, BS1 = 2, LO = 5; // kolejność z server/defaults.js

test('święta i tygodnie rozliczeniowe', () => {
  assert.equal(T.holiday('2026-04-05'), 'Wielkanoc');
  assert.equal(T.holiday('2026-06-04'), 'Boże Ciało');
  assert.equal(T.holiday('2024-12-24'), null);
  assert.equal(T.holiday('2025-12-24'), 'Wigilia');
  const w = monthWeeks('2026-11', { '2026-11-11': 'Święto' });
  assert.deepEqual([w.length, w[0].from, w.at(-1).to], [6, '2026-10-26', '2026-12-06']);
  assert.deepEqual(w.map(x => x.share), [0, 1, 0.8, 1, 1, 0.2], 'dni spoza miesiąca i święta obniżają normę');
  assert.equal(monthWeeks('2027-02').length, 4, 'luty od poniedziałku do niedzieli');
});

test('godziny ponad normę liczą się osobno w każdym tygodniu', () => {
  const w = monthWeeks('2026-11', { '2026-11-11': 'Święto' });
  const t = totals([{ date: '2026-11-02', p: 18, d: 2.5 }, { date: '2026-11-09', p: 10, d: 0 }, { date: '2026-11-15', p: 0, d: 5 }], w, 18);
  assert.deepEqual([t.p, t.d, t.total, t.norm, t.over], [28, 7.5, 35.5, 72, 3.1]);
  assert.deepEqual(t.weeks.slice(1, 3).map(x => [x.norm, x.over]), [[18, 2.5], [14.4, 0.6]]);
  assert.equal(totals([], w, null).over, null, 'bez normy nie zgadujemy');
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
  for (const p of ['/admin/users', '/admin/logins', '/admin/audit', '/admin/schools', '/admin/closures', '/report/2026-11'])
    assert.equal((await anna('GET', p)).status, 403, p);
  assert.equal((await client()('GET', '/card/2026-11')).status, 401);
  assert.equal((await piotr('GET', `/card/2026-11?user=${a}`)).status, 403);
  assert.equal((await piotr('PUT', '/card/2026-11', { user: a, cells: [cell('2026-11-02', T1, 1, 0)] })).status, 403);
  assert.equal((await piotr('POST', '/admin/import', { users: [] })).status, 403);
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
  await admin('POST', '/admin/users', { login: 'ewa.nowak', first_name: 'Ewa', last_name: 'Nowak', role: 'pracownik', pensum: 18, ...temp });
  const ewa = client();
  const { salt } = (await ewa('GET', '/salt?login=EWA.nowak')).data;
  assert.equal(salt, temp.salt);
  assert.equal((await ewa('POST', '/login', { login: 'ewa.nowak', key: await deriveKey('tymczasowe-1', salt) })).data.must_change, true);
  assert.equal((await ewa('GET', '/card/2026-11')).status, 403);
  assert.equal((await ewa('POST', '/password', { current: WRONG, ...cred })).status, 400);
  assert.equal((await ewa('POST', '/password', { current: temp.key, salt: 'x', key: cred.key })).status, 400);
  assert.equal((await ewa('POST', '/password', { current: temp.key, ...cred })).status, 200);
  assert.equal((await ewa('GET', '/card/2026-11')).status, 200);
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

test('karta: zapis, dni wolne, limit doby, nieaktualny ekran', async t => {
  const { app, add, as } = await setup(t);
  add('anna');
  const anna = await as('anna'), put = (cells, ym = '2026-11') => anna('PUT', `/card/${ym}`, { cells }).then(r => r.status);
  assert.equal(await put([cell('2026-11-02', T1, 5, 1.25), cell('2026-11-02', LO, 2, 0)]), 200);
  assert.equal(await put([cell('2026-11-02', T1, 6, 0)]), 409, 'ekran pokazywał inne godziny');
  assert.equal(await put([cell('2026-11-11', T1, 5, 0)]), 400, 'święto');
  assert.equal(await put([cell('2026-12-23', T1, 5, 0)], '2026-12'), 400, 'przerwa świąteczna');
  assert.equal(await put([cell('2027-02-01', T1, 5, 0)], '2027-02'), 400, 'ferie');
  assert.equal(await put([cell('2026-12-01', T1, 5, 0)]), 400, 'inny miesiąc');
  assert.equal(await put([cell('2026-11-07', 7, 5, 0)]), 200, 'sobota jest otwarta');
  assert.equal(await put([cell('2026-11-03', T1, 20, 0), cell('2026-11-03', LO, 5, 0)]), 400, 'ponad dobę');
  for (const bad of [-1, 25, 1.1, '5', null]) assert.equal(await put([cell('2026-11-04', T1, bad, 0)]), 400, String(bad));
  assert.equal(await put([cell('2026-11-04', 99, 5, 0)]), 400, 'nieznana szkoła');
  assert.equal(await put([cell('2026-11-04', T1, 1, 0), cell('2026-11-04', T1, 2, 0)]), 400, 'powtórzone pole');
  assert.equal(app.db.get('SELECT COUNT(*) n FROM hours').n, 3, 'błędny zapis wycofuje się w całości');
  assert.equal(await put([cell('2026-11-02', LO, 0, 0, [2, 0])]), 200);
  const m = (await anna('GET', '/card/2026-11')).data;
  assert.deepEqual(m.rows.map(r => [r.date, r.department_id, r.p, r.d]).sort(), [['2026-11-02', T1, 5, 1.25], ['2026-11-07', 7, 5, 0]]);
  assert.equal(m.changes.length, 0, 'własne niezaakceptowane zmiany to nie korekty');
  const many = await Promise.all(Array.from({ length: 6 }, () => put([cell('2026-11-05', T1, 3, 0)])));
  assert.equal(many.filter(s => s === 200).length, 1, 'równoległe zapisy');
});

test('akceptacja według szkół i korekty', async t => {
  const { app, add, as } = await setup(t);
  const a = add('anna'), j = add('jola'), appr = (u, d) => app.db.run('INSERT INTO approvers VALUES (?,?)', u, d);
  appr(j, T1); appr(j, BS1);
  const anna = await as('anna'), jola = await as('jola'), admin = await as('admin');
  await anna('PUT', '/card/2026-11', { cells: [cell('2026-11-02', T1, 5, 1), cell('2026-11-02', LO, 2, 0), cell('2026-11-03', T1, 4, 0)] });
  const ok = (c, cells, approved = true, user = a) => c('POST', '/card/2026-11/approve', { user, approved, cells }).then(r => r.status);
  const seen = (await jola('GET', `/card/2026-11?user=${a}`)).data;
  assert.deepEqual(seen.rows.map(r => r.department_id), [T1, T1], 'widzi tylko swoje szkoły');
  assert.equal(seen.user.pensum, null);
  assert.equal(await ok(jola, [cell('2026-11-02', LO, 2, 0)]), 403);
  assert.equal(await ok(jola, [cell('2026-11-02', T1, 9, 9)]), 409, 'nie to, co na ekranie');
  assert.equal(await ok(anna, [cell('2026-11-02', T1, 5, 1)]), 403, 'nie własne');
  assert.equal(await ok(admin, [cell('2026-11-02', T1, 5, 1)]), 403, 'administrator bez przypisania');
  assert.equal(await ok(jola, [cell('2026-11-02', T1, 5, 1), cell('2026-11-03', T1, 4, 0)]), 200);
  // Zmiana godzin cofa akceptację tylko tego dnia i zostawia ślad.
  await anna('PUT', '/card/2026-11', { cells: [cell('2026-11-02', T1, 6, 1, [5, 1])] });
  let m = (await anna('GET', '/card/2026-11')).data;
  assert.deepEqual(m.rows.filter(r => r.approved_at).map(r => r.date), ['2026-11-03']);
  assert.deepEqual(m.changes.map(c => [c.old_p, c.new_p, c.actor]), [[5, 6, 'anna']]);
  assert.equal((await jola('PUT', '/card/2026-11', { user: a, cells: [cell('2026-11-02', LO, 1, 0, [2, 0])] })).status, 403);
  assert.equal((await jola('PUT', '/card/2026-11', { user: a, cells: [cell('2026-11-03', T1, 3, 0, [4, 0])] })).status, 200);
  m = (await anna('GET', '/card/2026-11')).data;
  assert.equal(m.changes[0].actor, 'jola');
  assert.equal(m.rows.some(r => r.approved_at), false);
  const rep = (await jola('GET', '/report/2026-11')).data, all = (await admin('GET', '/report/2026-11')).data;
  assert.deepEqual([rep.people.length, rep.rows.length, rep.full], [1, 2, false]);
  assert.deepEqual([all.people.length, all.rows.length, all.full], [3, 3, true]);
});

test('wczytywanie listy: nowe konta, aktualizacja, przypisania z paczki', async t => {
  const { app, client, add, as } = await setup(t);
  add('stary');
  await presetApprovers(app.db, { nowa43: ['LO', 'BS2'], szef15: '*' });
  await presetApprovers(app.db, { nowa43: ['LO', 'BS2'], szef15: '*' });
  const admin = await as('admin'), temp = await newCredentials('tymczasowe-1');
  const u = (login, x = {}) => ({ login, first_name: 'Anna', last_name: 'Nowa', email: 'a@example.com', pensum: 18, ...x });
  assert.equal((await admin('POST', '/admin/import', { users: [u('nowa43')] })).status, 409, 'nowe konto bez hasła');
  const r = await admin('POST', '/admin/import', { users: [u('NOWA43', temp), u('szef15', temp), u('stary', { last_name: 'Zmieniona', pensum: null })] });
  assert.deepEqual(r.data, { created: ['nowa43', 'szef15'], updated: 1 });
  const users = (await admin('GET', '/admin/users')).data, by = l => users.find(x => x.login === l);
  assert.deepEqual([by('nowa43').approves, by('nowa43').pensum, by('nowa43').must_change], ['3,5', 18, 1]);
  assert.equal(by('szef15').approves.split(',').length, 7);
  assert.equal(by('stary').name, 'Anna Zmieniona');
  assert.equal((await client()('POST', '/login', { login: 'nowa43', key: temp.key })).data.must_change, true);
  await as('stary'); // dotychczasowe hasło nadal działa
  assert.equal((await admin('POST', '/admin/import', { users: [u('x1y', temp), u('X1Y', temp)] })).status, 400);
  await admin('PUT', `/admin/users/${by('nowa43').id}`, { ...u('nowa43'), role: 'pracownik', approves: [1] });
  await presetApprovers(app.db, { nowa43: ['LO', 'BS2'], szef15: '*' });
  assert.equal((await admin('GET', '/admin/users')).data.find(x => x.login === 'nowa43').approves, '1', 'paczka nie cofa zmian z panelu');
});

test('szkoły i dni wolne', async t => {
  const { add, as } = await setup(t);
  add('anna');
  const anna = await as('anna'), admin = await as('admin');
  assert.deepEqual((await admin('GET', '/admin/schools')).data.map(s => s.name), ['Technikum', 'BS1', 'BS2', 'SPdD', 'LO', 'KKZ', 'CKZ']);
  assert.equal((await admin('POST', '/admin/schools', { name: 'lo' })).status, 409);
  await admin('PUT', `/admin/schools/${LO}`, { name: 'Liceum', active: false });
  assert.equal((await anna('PUT', '/card/2026-11', { cells: [cell('2026-11-02', LO, 1, 0)] })).status, 400);
  assert.equal((await admin('POST', '/admin/closures', { name: 'Dzień dyrektorski', date_from: '2026-11-13' })).status, 200);
  assert.equal((await anna('PUT', '/card/2026-11', { cells: [cell('2026-11-13', T1, 1, 0)] })).status, 400);
  const c = (await admin('GET', '/admin/closures')).data.find(x => x.date_from === '2026-11-13');
  await admin('DELETE', `/admin/closures/${c.id}`);
  assert.equal((await anna('PUT', '/card/2026-11', { cells: [cell('2026-11-13', T1, 1, 0)] })).status, 200);
});

test('aktualizacja bazy z pierwszej wersji zachowuje konta', async () => {
  const db = openDb(':memory:');
  await prepare(db);
  for (const x of ['staff', 'approvers', 'approver_rules', 'corrections', 'hours', 'closures', 'departments']) db.run(`DROP TABLE ${x}`);
  db.run(`DELETE FROM settings WHERE key = 'schema'`);
  const salt = db.get(`SELECT value FROM settings WHERE key = 'salt_secret'`).value;
  await presetAdmin(db, 'skrot-1', '2026-12-26');
  db.run(`UPDATE users SET pass_hash = 'zmienione'`);
  await prepare(db); await presetAdmin(db, 'skrot-1', '2026-12-27'); await prepare(db);
  assert.equal(db.get('SELECT pass_hash h FROM users').h, 'zmienione', 'ta sama paczka nie cofa zmiany hasła');
  assert.equal(db.get(`SELECT value FROM settings WHERE key = 'salt_secret'`).value, salt);
  assert.deepEqual([db.get('SELECT COUNT(*) n FROM departments').n, db.get('SELECT COUNT(*) n FROM closures').n], [7, 4]);
  db.close();
});

test('żądania z obcych stron są odrzucane', async t => {
  const { base } = await setup(t);
  assert.equal((await fetch(base + '/api/login', { method: 'POST', body: '{}' })).status, 415);
  assert.equal((await fetch(base + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json', 'sec-fetch-site': 'cross-site' }, body: '{}' })).status, 403);
  assert.equal((await fetch(base + '/../server/app.js')).status, 404);
});
