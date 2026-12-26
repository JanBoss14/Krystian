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
const user = await ok('nowe konto', admin('POST', '/admin/users', { login, first_name: '<b>Osoba</b>', last_name: 'Testowa', pensum: 18, role: 'pracownik', ...temp }));
await ok('zajęty login', admin('POST', '/admin/users', { login: login.toUpperCase(), first_name: 'X', last_name: 'Y', role: 'pracownik', ...temp }), 409);
const u = client();
await ok('logowanie pracownika', signIn(u, login, TEMP));
await ok('przed zmianą hasła', u('GET', '/card/2026-11'), 403);
await ok('własne hasło', u('POST', '/password', { current: temp.key, ...cred }));
const cell = (date, department_id, p, d, was = [0, 0]) => ({ date, department_id, p, d, was });
const schools = await ok('szkoły', admin('GET', '/admin/schools')), id = name => schools.find(s => s.name === name).id;
const cells = [cell('2026-11-02', id('Technikum'), 5, 1), cell('2026-11-02', id('LO'), 2, 0), cell('2026-11-03', id('LO'), 3, 0.25)];
await ok('zapis karty', u('PUT', '/card/2026-11', { cells }));
await ok('nieaktualny ekran', u('PUT', '/card/2026-11', { cells }), 409);
await ok('święto', u('PUT', '/card/2026-11', { cells: [cell('2026-11-11', id('LO'), 1, 0)] }), 400);
await ok('ferie', u('PUT', '/card/2027-02', { cells: [cell('2027-02-02', id('LO'), 1, 0)] }), 400);
await ok('raport bez uprawnień', u('GET', '/report/2026-11'), 403);
const boss = `szef.${tag}`, extra = Array.from({ length: 19 }, (_, i) => ({ login: `n${i}.${tag}`, first_name: 'Osoba', last_name: `Nr ${i}`, pensum: 18, ...temp }));
const imported = await ok('wczytanie listy', admin('POST', '/admin/import', { users: [{ login: boss, first_name: 'Szef', last_name: 'Liceum', ...temp }, ...extra] }));
assert.equal(imported.created.length, 20);
assert.equal((await ok('ponowne wczytanie', admin('POST', '/admin/import', { users: extra.map(({ salt, key, ...x }) => x) }))).updated, 19);
const bossId = (await ok('użytkownicy', admin('GET', '/admin/users'))).find(x => x.login === boss).id;
await ok('przypisanie szkoły', admin('PUT', `/admin/users/${bossId}`, { login: boss, first_name: 'Szef', last_name: 'Liceum', role: 'pracownik', approves: [id('LO')] }));
const b = client();
await ok('logowanie akceptującego', signIn(b, boss, TEMP));
await ok('hasło akceptującego', b('POST', '/password', { current: temp.key, ...cred }));
assert.equal((await ok('karta u akceptującego', b('GET', `/card/2026-11?user=${user.id}`))).rows.length, 2);
await ok('cudza szkoła', b('POST', '/card/2026-11/approve', { user: user.id, approved: true, cells: [cells[0]] }), 403);
await ok('akceptacja', b('POST', '/card/2026-11/approve', { user: user.id, approved: true, cells: cells.slice(1) }));
await ok('korekta', b('PUT', '/card/2026-11', { user: user.id, cells: [cell('2026-11-03', id('LO'), 2, 0, [3, 0.25])] }));
const card = await ok('karta po korekcie', u('GET', '/card/2026-11'));
assert.deepEqual([card.changes.length, card.rows.filter(r => r.approved_at).length], [1, 1]);
const rep = await ok('raport', admin('GET', '/report/2026-11'));
assert.equal(rep.rows.filter(r => r[0] === user.id).length, 3);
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
await ok('historia do Excela', admin('GET', '/admin/logins?all=1'));
console.log(`Wszystko działa: ${n} sprawdzeń.`);
