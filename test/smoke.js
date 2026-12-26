// Sprawdza działającą aplikację przez HTTP, na przykład `npm run dev:cloudflare`:
//   node test/smoke.js http://localhost:8787 KOD_STARTOWY
// Tworzy konta i wpisy testowe, więc nie uruchamiaj na bazie z prawdziwymi danymi.
import assert from 'node:assert/strict';
import { deriveKey, newCredentials } from '../public/password.js';

const [base, code] = process.argv.slice(2);
const client = () => {
  let cookie = '';
  return async (method, path, body) => {
    const r = await fetch(`${base}/api${path}`, { method, headers: { cookie, 'content-type': 'application/json' }, body: method === 'GET' ? undefined : JSON.stringify(body || {}) });
    const set = r.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    const raw = await r.text();
    return { status: r.status, data: r.headers.get('content-type').includes('json') ? JSON.parse(raw) : raw };
  };
};
let n = 0;
const ok = async (label, promise, status = 200) => {
  const r = await promise;
  assert.equal(r.status, status, `${label}: ${JSON.stringify(r.data)}`);
  n++;
  return r.data;
};
const PASS = 'zielona-herbata-7', TEMP = 'tymczasowe-haslo-1', tag = Date.now().toString(36);
const cred = await newCredentials(PASS), temp = await newCredentials(TEMP);
const admin = client(), login = `test.${tag}`;
const signIn = async (c, name, password) => c('POST', '/login', { login: name, key: await deriveKey(password, (await c('GET', `/salt?login=${name}`)).data.salt) });
if ((await ok('informacje', admin('GET', '/info'))).setup) await ok('pierwsze uruchomienie', admin('POST', '/setup', { code, name: 'Administrator', company: 'Firma testowa', ...cred }));
await ok('logowanie administratora', signIn(admin, 'admin', PASS));
const user = await ok('nowe konto', admin('POST', '/admin/users', { login, name: '<b>Osoba</b> Testowa', role: 'pracownik', daily_norm: 480, start_date: '2026-01-01', ...temp }));
await ok('zajęty login', admin('POST', '/admin/users', { login: login.toUpperCase(), name: 'X', role: 'pracownik', daily_norm: 480, start_date: '2026-01-01', ...temp }), 409);
const u = client();
await ok('logowanie pracownika', signIn(u, login, TEMP));
await ok('przed zmianą hasła', u('GET', '/month/2026-11'), 403);
await ok('własne hasło', u('POST', '/password', { current: temp.key, ...cred }));
const w = (date, start, end) => ({ kind: 'praca', date, start, end });
await ok('dzień pracy', u('POST', '/entries', w('2026-11-02', '08:00', '17:30')));
await ok('nakładanie', u('POST', '/entries', w('2026-11-02', '17:00', '18:00')), 409);
await ok('noc zmiany czasu', u('POST', '/entries', w('2026-10-24', '22:00', '06:00')));
assert.equal((await ok('październik', u('GET', '/month/2026-10'))).days[23].worked, 540);
assert.equal((await ok('urlop', u('POST', '/entries', { kind: 'urlop', date: '2026-11-09', until: '2026-11-13' }))).count, 4);
await ok('zakres z błędem', u('POST', '/entries', { kind: 'urlop', date: '2026-11-05', until: '2026-11-10' }), 409);
let m = await ok('listopad', u('GET', '/month/2026-11'));
assert.deepEqual([m.summary.work, m.summary.absence, m.summary.nominal, m.summary.over], [570, 1920, 9600, 90], 'sumy; błędny zakres musi się wycofać w całości');
const id = m.days[1].entries[0].id;
await ok('edycja', u('PUT', `/entries/${id}`, w('2026-11-02', '08:00', '16:00')));
await ok('wejście', u('POST', '/punch', { action: 'in' }));
assert.ok((await ok('zespół', admin('GET', '/admin/team/2026-11'))).present.some(p => p.id === user.id));
const open = (await ok('odbicie', u('GET', '/punch'))).open;
await ok('usunięcie', u('DELETE', `/entries/${open.id}`));
await ok('wysłanie', u('POST', '/month/2026-11/submit'));
await ok('po wysłaniu', u('DELETE', `/entries/${id}`), 409);
await ok('zatwierdzenie', admin('POST', '/admin/month/2026-11', { user: user.id, action: 'approve' }));
assert.match(await ok('csv', admin('GET', '/admin/month/2026-11/csv')), /^\ufeff?"Pracownik"/);
await ok('panel dla pracownika', u('GET', '/admin/users'), 403);
await ok('blokada', admin('POST', `/admin/users/${user.id}/block`, { reason: 'Test' }));
await ok('po blokadzie', u('GET', '/me'), 401);
await ok('logowanie zablokowanego', signIn(client(), login, PASS), 403);
await ok('odblokowanie', admin('POST', `/admin/users/${user.id}/unblock`));
const bad = client();
const tries = await Promise.all(Array.from({ length: 7 }, () => bad('POST', '/login', { login, key: 'x'.repeat(43) })));
assert.equal(tries.filter(r => r.status === 429).length, 2, 'limit prób');
const log = await ok('historia logowań', admin('GET', `/admin/logins?user=${user.id}`));
assert.deepEqual([...new Set(log.rows.map(r => r.result))].sort(), ['blocked', 'ok', 'throttled', 'wrong']);
assert.ok(log.rows[0].ip, 'adres IP');
await ok('dziennik', admin('GET', '/admin/audit'));
await ok('historia do Excela', admin('GET', '/admin/logins/csv'));
console.log(`Wszystko działa: ${n} sprawdzeń.`);
