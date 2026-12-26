import * as T from './time.js';
import { APPLY_RULES, openSession } from './session.js';
import { storeKey, saltOf, verifyKey, sameSecret, fakeSalt, newToken, hashToken } from './auth.js';

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const SESSION_IDLE = 12 * HOUR, SESSION_MAX = 7 * DAY;
const THROTTLE = 15 * MIN, TRIES_PER_LOGIN = 5, TRIES_PER_IP = 30;
const RESULTS = { ok: 'Zalogowano', wrong: 'Błędne hasło', unknown: 'Nieznany login', blocked: 'Konto zablokowane', throttled: 'Za dużo prób' };

class Fail extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const fail = (message, status = 400) => { throw new Fail(status, message); };
const text = (v, max, label) => {
  const s = typeof v === 'string' ? v.trim() : '';
  if (s.length > max) fail(`${label}: najwyżej ${max} znaków.`);
  return s;
};
const need = (v, max, label) => text(v, max, label) || fail(`Uzupełnij pole: ${label.toLowerCase()}.`);

// Do tego skrótu nie pasuje żaden klucz; wyrównuje pracę przy nieznanym loginie.
const dummy = `x.${'A'.repeat(43)}`;

// Cała logika aplikacji, wspólna dla wszystkich sposobów uruchomienia. Powstaje na
// czas jednego żądania; `raw` to adapter bazy (db-node.js, db-cloudflare.js).
export function createApp({ raw, setupCode, loginLogDays = 365 }) {
  const LOGIN_LOG_DAYS = loginLogDays, db = openSession(raw);
  const empty = async () => !(await db.get('SELECT 1 FROM users LIMIT 1'));

  // Sprzątanie starych logowań i sesji, najwyżej raz na dobę, przy okazji logowania.
  async function cleanup() {
    const now = Date.now(), last = await db.get(`SELECT value FROM settings WHERE key = 'cleanup'`);
    if (last && now - Number(last.value) < DAY) return;
    await db.run(`INSERT INTO settings VALUES ('cleanup', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value`, String(now));
    await db.run('DELETE FROM logins WHERE at < ?', now - LOGIN_LOG_DAYS * DAY);
    await db.run('DELETE FROM sessions WHERE created_at < ? OR seen_at < ?', now - SESSION_MAX, now - SESSION_IDLE);
  }

  const audit = async (actor, target, action, detail = '') =>
    await db.run('INSERT INTO audit (at,actor_id,target_id,action,detail) VALUES (?,?,?,?,?)', Date.now(), actor, target, action, detail);
  const getUser = async id => (await db.get('SELECT * FROM users WHERE id = ?', Number(id) || 0)) || fail('Nie ma takiego użytkownika.', 404);
  const company = async () => (await db.get(`SELECT value FROM settings WHERE key = 'company'`)).value;
  const approves = async id => (await db.all('SELECT department_id id FROM approvers WHERE user_id = ?', id)).map(r => r.id);
  const profile = async u => ({ id: u.id, login: u.login, name: u.name, role: u.role, must_change: !!u.must_change, approver: (await approves(u.id)).length > 0, company: await company() });

  // ---------- logowanie ----------

  const readKey = k => typeof k === 'string' && /^[\w-]{43}$/.test(k) ? k : fail('Nieprawidłowe dane logowania. Odśwież stronę i spróbuj ponownie.');
  const readCredentials = async ({ salt, key }) => {
    if (typeof salt !== 'string' || !/^[\w-]{22}$/.test(salt)) fail('Nieprawidłowe dane hasła. Odśwież stronę i spróbuj ponownie.');
    return await storeKey(salt, readKey(key));
  };
  async function salt({ query }) {
    const name = (query.get('login') || '').trim().slice(0, 60);
    const user = await db.get('SELECT pass_hash FROM users WHERE login = ?', name);
    return { salt: user ? saltOf(user.pass_hash) : (await fakeSalt((await db.get(`SELECT value FROM settings WHERE key = 'salt_secret'`)).value, name)) };
  }

  // Pierwsze uruchomienie: konto administratora zakłada osoba, która zna kod startowy.
  async function setup({ body, ip, ua }) {
    if (!(await empty())) fail('Aplikacja jest już skonfigurowana. Zaloguj się.', 409);
    if (!setupCode) fail('Brak kodu startowego. Ustaw sekret SETUP_CODE w Cloudflare i spróbuj ponownie.', 503);
    const attempt = (await db.run(`INSERT INTO logins (at,login,result,ip,ua) VALUES (?,'kod startowy','wrong',?,?)`, Date.now(), ip, ua)).lastInsertRowid;
    if ((await db.get(`SELECT COUNT(*) n FROM logins WHERE login = 'kod startowy' AND result = 'wrong' AND at > ? AND id < ?`, Date.now() - THROTTLE, attempt)).n >= 10) fail('Za dużo nieudanych prób. Spróbuj ponownie za 15 minut.', 429);
    if (!(await sameSecret(String(body.code ?? '').trim(), setupCode.trim()))) fail('Kod startowy się nie zgadza.', 401);
    await db.run('DELETE FROM logins WHERE id = ?', attempt);
    const hash = await readCredentials(body), name = need(body.name, 100, 'Imię i nazwisko'), firm = need(body.company, 100, 'Nazwa szkoły lub zespołu');
    const cookie = await db.tx(async () => {
      if (!(await empty())) fail('Aplikacja jest już skonfigurowana. Zaloguj się.', 409);
      await db.run(`INSERT INTO users (id,login,name,role,start_date,pass_hash,must_change,created_at) VALUES (1,'admin',?,'admin',?,?,0,?)`, name, T.today(), hash, Date.now());
      await db.run(`UPDATE settings SET value = ? WHERE key = 'company'`, firm);
      await audit(1, 1, 'Uruchomiono aplikację');
      return await startSession(1, ip, ua);
    });
    return { ...(await profile((await getUser(1)))), cookie };
  }

  async function login({ body, ip, ua }) {
    const name = typeof body.login === 'string' ? body.login.trim().slice(0, 60) : '';
    const key = readKey(body.key);
    if (!name) fail('Wpisz login i hasło.');
    const user = await db.get('SELECT * FROM users WHERE login = ?', name);
    // W polu loginu ludzie czasem wpisują hasło, więc nieznanych wartości nie zapisujemy w całości.
    const shown = user ? user.login : `${name.slice(0, 2)}•••`;
    const now = Date.now(), since = now - THROTTLE;
    // Próbę zapisujemy przed sprawdzeniem i liczymy tylko wcześniejsze, żeby
    // równoległe żądania nie ominęły limitu.
    const attempt = (await db.run('INSERT INTO logins (at,user_id,login,result,ip,ua) VALUES (?,?,?,?,?,?)', now, user?.id ?? null, shown, user ? 'wrong' : 'unknown', ip, ua)).lastInsertRowid;
    const mark = async result => { await db.run('UPDATE logins SET result = ? WHERE id = ?', result, attempt); };
    const lastOk = user ? (await db.get(`SELECT MAX(at) t FROM logins WHERE user_id = ? AND ip = ? AND result = 'ok'`, user.id, ip)).t || 0 : 0;
    const perLogin = (await db.get(`SELECT COUNT(*) n FROM logins WHERE login = ? AND ip = ? AND at > ? AND id < ? AND result IN ('wrong','unknown')`, shown, ip, Math.max(since, lastOk), attempt)).n;
    const perIp = (await db.get(`SELECT COUNT(*) n FROM logins WHERE ip = ? AND at > ? AND id < ? AND result IN ('wrong','unknown')`, ip, since, attempt)).n;
    if (perLogin >= TRIES_PER_LOGIN || perIp >= TRIES_PER_IP) {
      await mark('throttled');
      fail('Za dużo nieudanych prób. Spróbuj ponownie za 15 minut.', 429);
    }
    if (!(await verifyKey(key, user?.pass_hash || dummy)) || !user) fail('Login lub hasło się nie zgadza.', 401);
    if (user.blocked_at) {
      await mark('blocked');
      fail('To konto jest zablokowane. Skontaktuj się z administratorem.', 403);
    }
    await mark('ok');
    await cleanup();
    return { ...(await profile(user)), cookie: (await startSession(user.id, ip, ua)) };
  }

  async function startSession(userId, ip, ua) {
    const token = newToken(), now = Date.now();
    await db.run('INSERT INTO sessions (token_hash,user_id,created_at,seen_at,ip,ua) VALUES (?,?,?,?,?,?)', (await hashToken(token)), userId, now, now, ip, ua);
    return token;
  }

  async function currentSession(cookie) {
    const token = /(?:^|;\s*)sid=([\w-]+)/.exec(cookie || '')?.[1];
    if (!token) return null;
    const now = Date.now();
    const s = await db.get(`SELECT s.id sid, s.created_at screated, s.seen_at, u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?`, (await hashToken(token)));
    if (!s || s.blocked_at || now - s.screated > SESSION_MAX || now - s.seen_at > SESSION_IDLE) return null;
    if (now - s.seen_at > MIN) await db.run('UPDATE sessions SET seen_at = ? WHERE id = ?', now, s.sid);
    return s;
  }

  async function changePassword({ me, body, ip, ua }) {
    // Ten sam limit prób co przy logowaniu, na wypadek przejętej sesji.
    const attempt = (await db.run(`INSERT INTO logins (at,user_id,login,result,ip,ua) VALUES (?,?,?,'wrong',?,?)`, Date.now(), me.id, me.login, ip, ua)).lastInsertRowid;
    const tries = (await db.get(`SELECT COUNT(*) n FROM logins WHERE user_id = ? AND result = 'wrong' AND at > ? AND id < ?`, me.id, Date.now() - THROTTLE, attempt)).n;
    if (tries >= TRIES_PER_LOGIN * 2) fail('Za dużo nieudanych prób. Spróbuj ponownie za 15 minut.', 429);
    if (!(await verifyKey(readKey(body.current), me.pass_hash))) fail('Obecne hasło się nie zgadza.');
    await db.run('DELETE FROM logins WHERE id = ?', attempt);
    const hash = await readCredentials(body);
    return await db.tx(async () => {
      await db.run('UPDATE users SET pass_hash = ?, must_change = 0 WHERE id = ?', hash, me.id);
      await db.run('DELETE FROM sessions WHERE user_id = ?', me.id);
      await audit(me.id, me.id, 'Zmiana własnego hasła');
      return { ok: true, cookie: (await startSession(me.id, ip, ua)) };
    });
  }

  // ---------- karta godzin ----------

  const month = s => T.isMonth(s) ? s : fail('Nieprawidłowy miesiąc.');
  const departments = () => db.all('SELECT id, name, active FROM departments ORDER BY id');
  const hour = v => typeof v === 'number' && v >= 0 && v <= 24 && Number.isInteger(v * 4) ? v : fail('Godziny podaj jako liczbę od 0 do 24, z dokładnością do ćwierci.');

  // Dni wolne widoczne na karcie miesiąca, razem z brzegami sąsiednich miesięcy.
  async function lockedDays(ym) {
    const from = T.addDays(`${ym}-01`, -6), to = T.addDays(T.monthDays(ym).at(-1), 6), locked = {};
    const closures = await db.all('SELECT * FROM closures WHERE date_from <= ? AND date_to >= ? ORDER BY id', to, from);
    for (let d = from; d <= to; d = T.addDays(d, 1)) {
      const reason = T.holiday(d) || closures.find(c => c.date_from <= d && c.date_to >= d)?.name;
      if (reason) locked[d] = reason;
    }
    return locked;
  }

  // Co zalogowana osoba może zrobić z kartą: null oznacza wszystkie szkoły.
  async function access(me, id) {
    const own = !id || Number(id) === me.id;
    const user = own ? me : await getUser(id), mine = await approves(me.id);
    if (!own && me.role !== 'admin' && !mine.length) fail('Nie masz dostępu do tej karty.', 403);
    const all = own || me.role === 'admin';
    return { user, own, see: all ? null : mine, edit: all ? null : mine, approve: own ? [] : mine };
  }

  async function getCard({ me, params, query }) {
    const ym = month(params[0]), { user, own, see, edit, approve } = await access(me, query.get('user'));
    const visible = r => !see || see.includes(r.department_id);
    const [schools, locked, rows, recent, staff, changes, approvers] = [
      await departments(), await lockedDays(ym),
      await db.all(`SELECT h.date, h.department_id, h.p, h.d, h.approved_at, a.name approved_by FROM hours h LEFT JOIN users a ON a.id = h.approved_by WHERE h.user_id = ? AND h.date BETWEEN ? AND ?`, user.id, `${ym}-01`, `${ym}-31`),
      await db.all('SELECT DISTINCT department_id id FROM hours WHERE user_id = ? AND date BETWEEN ? AND ?', user.id, T.addDays(`${ym}-01`, -40), `${ym}-31`),
      await db.get('SELECT email, pensum FROM staff WHERE user_id = ?', user.id),
      await db.all(`SELECT c.*, a.name actor FROM corrections c JOIN users a ON a.id = c.actor_id WHERE c.user_id = ? AND c.date BETWEEN ? AND ? ORDER BY c.id DESC LIMIT 100`, user.id, `${ym}-01`, `${ym}-31`),
      await db.all('SELECT p.department_id, u.name FROM approvers p JOIN users u ON u.id = p.user_id WHERE u.blocked_at IS NULL ORDER BY u.name'),
    ];
    const full = !see || schools.every(s => !s.active || see.includes(s.id));
    return { month: ym, own, full, locked, edit, approve, schools, approvers,
      user: { id: user.id, name: user.name, login: user.login, email: staff?.email || '', pensum: full ? staff?.pensum ?? null : null },
      rows: rows.filter(visible), recent: recent.map(r => r.id).filter(id => !see || see.includes(id)), changes: changes.filter(visible) };
  }

  const cellKey = c => `${c.date}|${c.department_id}`;
  function readCells(body, ym) {
    if (!Array.isArray(body.cells) || !body.cells.length || body.cells.length > 400) fail('Nie ma nic do zapisania.');
    const seen = new Set();
    return body.cells.map(c => {
      const cell = { date: c?.date, department_id: Number(c?.department_id), p: hour(c?.p), d: hour(c?.d) };
      if (!T.isDate(cell.date) || !cell.date.startsWith(ym)) fail('Wpisywać można tylko dni wybranego miesiąca.');
      if (seen.has(cellKey(cell))) fail('Ten sam dzień i szkoła powtarzają się.');
      seen.add(cellKey(cell));
      return cell;
    });
  }
  const currentHours = async (userId, ym) => new Map((await db.all('SELECT date, department_id, p, d, approved_at FROM hours WHERE user_id = ? AND date BETWEEN ? AND ?', userId, `${ym}-01`, `${ym}-31`)).map(r => [cellKey(r), r]));
  const STALE = 'Karta zmieniła się w międzyczasie. Odśwież stronę i wprowadź zmiany jeszcze raz.';

  async function saveCard({ me, body, params }) {
    const ym = month(params[0]), cells = readCells(body, ym), now = Date.now();
    return db.tx(async () => {
      const { user, own, edit } = await access(me, body.user);
      const schools = new Map((await departments()).map(s => [s.id, s])), locked = await lockedDays(ym), before = await currentHours(user.id, ym);
      const save = [], remove = [], log = [];
      cells.forEach((c, i) => {
        const old = before.get(cellKey(c)), was = body.cells[i].was;
        if (!Array.isArray(was) || was[0] !== (old?.p || 0) || was[1] !== (old?.d || 0)) fail(STALE, 409);
        if (locked[c.date] && (c.p || c.d)) fail(`${c.date} to dzień wolny (${locked[c.date]}), nie można wpisać godzin.`);
        const school = schools.get(c.department_id);
        if (!school || (!school.active && !old)) fail('Wybierz szkołę z listy.');
        if (edit && !edit.includes(c.department_id)) fail(`Nie możesz poprawiać godzin w szkole ${school.name}.`, 403);
        if (c.p === was[0] && c.d === was[1]) return;
        // Ślad zostaje, gdy poprawia ktoś inny albo zmieniają się zaakceptowane godziny.
        if (!own || old?.approved_at) log.push({ date: c.date, department_id: c.department_id, old_p: was[0], old_d: was[1], new_p: c.p, new_d: c.d });
        if (c.p || c.d) { save.push(c); before.set(cellKey(c), c); } else { remove.push(cellKey(c)); before.delete(cellKey(c)); }
      });
      const days = {};
      for (const c of before.values()) if ((days[c.date] = (days[c.date] || 0) + c.p + c.d) > 24) fail(`${c.date}: suma godzin ze wszystkich szkół przekracza 24.`);
      // Zmieniony dzień traci akceptację, bo nowy wiersz jej nie ma.
      if (save.length) await db.run(`INSERT OR REPLACE INTO hours (user_id,date,department_id,p,d,updated_at) SELECT ?, json_extract(value,'$.date'), json_extract(value,'$.department_id'), json_extract(value,'$.p'), json_extract(value,'$.d'), ? FROM json_each(?)`, user.id, now, JSON.stringify(save));
      if (remove.length) await db.run(`DELETE FROM hours WHERE user_id = ? AND date BETWEEN ? AND ? AND date || '|' || department_id IN (SELECT value FROM json_each(?))`, user.id, `${ym}-01`, `${ym}-31`, JSON.stringify(remove));
      if (log.length) await db.run(`INSERT INTO corrections (at,actor_id,user_id,date,department_id,old_p,old_d,new_p,new_d) SELECT ?,?,?, json_extract(value,'$.date'), json_extract(value,'$.department_id'), json_extract(value,'$.old_p'), json_extract(value,'$.old_d'), json_extract(value,'$.new_p'), json_extract(value,'$.new_d') FROM json_each(?)`, now, me.id, user.id, JSON.stringify(log));
      if (save.length || remove.length) await audit(me.id, user.id, own ? 'Zapisano kartę' : 'Skorygowano kartę', `${ym}, zmienione pola: ${save.length + remove.length}`);
      return { ok: true };
    });
  }

  async function approveCard({ me, body, params }) {
    const ym = month(params[0]), cells = readCells(body, ym), on = body.approved === true;
    return db.tx(async () => {
      const { user, own, approve } = await access(me, body.user);
      if (own) fail('Własne godziny musi zaakceptować inna osoba.', 403);
      const before = await currentHours(user.id, ym);
      for (const c of cells) {
        if (!approve.includes(c.department_id)) fail('Nie akceptujesz godzin w tej szkole.', 403);
        const now = before.get(cellKey(c));
        // Akceptujemy dokładnie to, co było widać na ekranie.
        if (!now || now.p !== c.p || now.d !== c.d) fail(STALE, 409);
      }
      await db.run(`UPDATE hours SET approved_by = ?, approved_at = ? WHERE user_id = ? AND date BETWEEN ? AND ? AND date || '|' || department_id IN (SELECT value FROM json_each(?))`,
        on ? me.id : null, on ? Date.now() : null, user.id, `${ym}-01`, `${ym}-31`, JSON.stringify(cells.map(cellKey)));
      await audit(me.id, user.id, on ? 'Zaakceptowano godziny' : 'Cofnięto akceptację', `${ym}, pola: ${cells.length}`);
      return { ok: true };
    });
  }

  // Cały miesiąc dla raportu. JSON składa baza, a sumy i plik Excel przeglądarka,
  // więc serwer nie przekracza darmowego limitu czasu nawet przy setkach osób.
  async function report({ me, params }) {
    const ym = month(params[0]), all = me.role === 'admin', mine = await approves(me.id), schools = await departments();
    if (!all && !mine.length) fail('Raport jest dostępny dla osób akceptujących i administratora.', 403);
    const scope = all ? '' : ' AND h.department_id IN (SELECT value FROM json_each(?))', args = [`${ym}-01`, `${ym}-31`, ...(all ? [] : [JSON.stringify(mine)])];
    const rows = await db.get(`SELECT json_group_array(json_array(h.user_id, h.date, h.department_id, h.p, h.d, a.name, h.approved_at)) j FROM hours h LEFT JOIN users a ON a.id = h.approved_by WHERE h.date BETWEEN ? AND ?${scope}`, ...args);
    const people = await db.get(`SELECT json_group_array(json_array(u.id, u.login, COALESCE(s.first_name, u.name), COALESCE(s.last_name, ''), COALESCE(s.email, ''), s.pensum, u.blocked_at IS NOT NULL)) j
      FROM users u LEFT JOIN staff s ON s.user_id = u.id WHERE ${all ? '1 = 1 OR ' : ''}u.id IN (SELECT h.user_id FROM hours h WHERE h.date BETWEEN ? AND ?${scope})`, ...args);
    const head = JSON.stringify({ month: ym, schools, approve: mine, full: all || schools.every(s => !s.active || mine.includes(s.id)), locked: await lockedDays(ym) });
    return { raw: `${head.slice(0, -1)},"people":${people.j},"rows":${rows.j}}` };
  }

  // ---------- panel administratora ----------

  const listUsers = () => db.all(`SELECT u.id, u.login, u.name, u.role, u.must_change, u.blocked_at, u.blocked_reason, s.first_name, s.last_name, COALESCE(s.email,'') email, s.pensum,
    (SELECT MAX(at) FROM logins l WHERE l.user_id = u.id AND l.result = 'ok') last_login,
    (SELECT COUNT(*) FROM sessions x WHERE x.user_id = u.id AND x.seen_at > ? AND x.created_at > ?) sessions,
    (SELECT group_concat(department_id) FROM approvers p WHERE p.user_id = u.id) approves
    FROM users u LEFT JOIN staff s ON s.user_id = u.id ORDER BY u.blocked_at IS NOT NULL, COALESCE(s.last_name, u.name) COLLATE NOCASE, u.name COLLATE NOCASE`, Date.now() - SESSION_IDLE, Date.now() - SESSION_MAX);

  function readPerson(b) {
    const login = need(b?.login, 40, 'Nazwa użytkownika').toLowerCase();
    if (!/^[\p{L}\d._@+-]{3,40}$/u.test(login)) fail(`Nazwa użytkownika „${login}”: od 3 do 40 znaków, bez spacji.`);
    const first_name = need(b.first_name, 60, 'Imię'), last_name = need(b.last_name, 60, 'Nazwisko');
    const pensum = b.pensum === null || b.pensum === undefined || b.pensum === '' ? null : Number(b.pensum);
    if (pensum !== null && !(pensum > 0 && pensum <= 60)) fail(`${login}: norma tygodniowa musi mieścić się między 0 a 60 godzin.`);
    return { login, first_name, last_name, name: `${first_name} ${last_name}`, email: text(b.email, 120, 'Adres e-mail'), pensum };
  }
  const readRole = r => ['pracownik', 'admin'].includes(r) ? r : fail('Wybierz uprawnienia.');
  const uniqueLogin = async (login, id = 0) => { if (await db.get('SELECT 1 FROM users WHERE login = ? AND id <> ?', login, id)) fail('Ta nazwa użytkownika jest już zajęta.', 409); };
  const saveStaff = (id, u) => db.run(`INSERT INTO staff (user_id,first_name,last_name,email,pensum) VALUES (?,?,?,?,?) ON CONFLICT (user_id) DO UPDATE SET first_name = excluded.first_name, last_name = excluded.last_name, email = excluded.email, pensum = excluded.pensum`, id, u.first_name, u.last_name, u.email, u.pensum);
  async function saveApprovals(id, list) {
    if (!Array.isArray(list)) return;
    await db.run('DELETE FROM approvers WHERE user_id = ?', id);
    await db.run('INSERT INTO approvers SELECT ?, id FROM departments WHERE id IN (SELECT value FROM json_each(?))', id, JSON.stringify(list.map(Number)));
  }

  // Hasło tymczasowe losuje przeglądarka administratora; serwer go nie zna.
  async function createUser({ me, body }) {
    const u = readPerson(body), role = readRole(body.role), hash = await readCredentials(body);
    return db.tx(async () => {
      await uniqueLogin(u.login);
      const id = (await db.get('SELECT MAX(id) + 1 id FROM users')).id;
      await db.run('INSERT INTO users (id,login,name,role,start_date,pass_hash,created_at) VALUES (?,?,?,?,?,?,?)', id, u.login, u.name, role, T.today(), hash, Date.now());
      await saveStaff(id, u);
      await saveApprovals(id, body.approves);
      for (const q of APPLY_RULES) await db.run(q);
      await audit(me.id, id, 'Dodano użytkownika', `${u.login}, ${role}`);
      return { id, login: u.login };
    });
  }

  async function updateUser({ me, body, params }) {
    return db.tx(async () => {
      const old = await getUser(params[0]), u = readPerson(body), role = readRole(body.role);
      const staff = await db.get('SELECT * FROM staff WHERE user_id = ?', old.id), had = (await approves(old.id)).join();
      await uniqueLogin(u.login, old.id);
      if (old.id === me.id && role !== 'admin') fail('Nie możesz odebrać uprawnień samemu sobie.', 409);
      await db.run('UPDATE users SET login = ?, name = ?, role = ? WHERE id = ?', u.login, u.name, role, old.id);
      await saveStaff(old.id, u);
      await saveApprovals(old.id, body.approves);
      const diff = [['login', old.login, u.login], ['imię i nazwisko', old.name, u.name], ['uprawnienia', old.role, role], ['e-mail', staff?.email, u.email], ['norma', staff?.pensum, u.pensum]]
        .filter(([, a, b]) => (a ?? '') !== (b ?? '')).map(([k, a, b]) => `${k}: ${a || 'brak'} na ${b || 'brak'}`);
      if (Array.isArray(body.approves) && had !== [...body.approves].map(Number).sort((a, b) => a - b).join()) diff.push('szkoły do akceptacji');
      if (diff.length) await audit(me.id, old.id, 'Zmieniono dane użytkownika', diff.join('; '));
      return { ok: true };
    });
  }

  // Wczytywanie z Excela, porcjami. Istniejącym kontom zmienia dane, nie hasła.
  async function importUsers({ me, body }) {
    if (!Array.isArray(body.users) || !body.users.length || body.users.length > 50) fail('Nieprawidłowa porcja danych.');
    const people = [];
    for (const b of body.users) people.push({ ...readPerson(b), hash: b.key ? await readCredentials(b) : null });
    const json = JSON.stringify(people);
    if (new Set(people.map(p => p.login)).size !== people.length) fail('W pliku powtarzają się nazwy użytkowników.');
    return db.tx(async () => {
      const known = new Set((await db.all('SELECT login FROM users WHERE login IN (SELECT json_extract(value, \'$.login\') FROM json_each(?))', json)).map(r => r.login.toLowerCase()));
      const fresh = people.filter(p => !known.has(p.login)), bare = fresh.find(p => !p.hash);
      if (bare) fail(`${bare.login}: brakuje hasła tymczasowego. Odśwież stronę i wczytaj plik ponownie.`, 409);
      const f = c => `json_extract(value,'$.${c}')`;
      if (fresh.length) await db.run(`INSERT INTO users (login,name,role,start_date,pass_hash,created_at) SELECT ${f('login')}, ${f('name')}, 'pracownik', ?, ${f('hash')}, ? FROM json_each(?)`, T.today(), Date.now(), JSON.stringify(fresh));
      if (known.size) await db.run(`UPDATE users SET name = (SELECT ${f('name')} FROM json_each(?) WHERE ${f('login')} = lower(users.login)) WHERE lower(login) IN (SELECT ${f('login')} FROM json_each(?))`, json, json);
      await db.run(`INSERT INTO staff (user_id,first_name,last_name,email,pensum) SELECT u.id, ${f('first_name')}, ${f('last_name')}, ${f('email')}, ${f('pensum')} FROM json_each(?) JOIN users u ON lower(u.login) = ${f('login')} WHERE true
        ON CONFLICT (user_id) DO UPDATE SET first_name = excluded.first_name, last_name = excluded.last_name, email = excluded.email, pensum = excluded.pensum`, json);
      for (const q of APPLY_RULES) await db.run(q);
      await audit(me.id, null, 'Wczytano użytkowników z pliku', `nowe: ${fresh.length}, zaktualizowane: ${known.size}`);
      return { created: fresh.map(p => p.login), updated: known.size };
    });
  }

  async function blockUser({ me, body, params }) {
    return await db.tx(async () => {
      const u = await getUser(params[0]);
      if (u.id === me.id) fail('Nie możesz zablokować własnego konta.', 409);
      if (u.blocked_at) fail('To konto jest już zablokowane.', 409);
      const reason = need(body.reason, 200, 'Powód blokady');
      await db.run('UPDATE users SET blocked_at = ?, blocked_reason = ? WHERE id = ?', Date.now(), reason, u.id);
      await db.run('DELETE FROM sessions WHERE user_id = ?', u.id);
      await audit(me.id, u.id, 'Zablokowano konto', reason);
      return { ok: true };
    });
  }
  async function unblockUser({ me, params }) {
    return await db.tx(async () => {
      const u = await getUser(params[0]);
      if (!u.blocked_at) fail('To konto nie jest zablokowane.', 409);
      await db.run('UPDATE users SET blocked_at = NULL, blocked_reason = NULL WHERE id = ?', u.id);
      await audit(me.id, u.id, 'Odblokowano konto');
      return { ok: true };
    });
  }
  async function resetPassword({ me, body, params }) {
    const id = (await getUser(params[0])).id;
    if (id === me.id) fail('Własne hasło zmienisz w ustawieniach konta.', 409);
    const hash = await readCredentials(body);
    return await db.tx(async () => {
      const u = await getUser(id);
      await db.run('UPDATE users SET pass_hash = ?, must_change = 1 WHERE id = ?', hash, u.id);
      await db.run('DELETE FROM sessions WHERE user_id = ?', u.id);
      await audit(me.id, u.id, 'Ustawiono hasło tymczasowe');
      return { login: u.login };
    });
  }
  async function endSessions({ me, params }) {
    return await db.tx(async () => {
      const u = await getUser(params[0]);
      await db.run('DELETE FROM sessions WHERE user_id = ? AND id <> ?', u.id, me.sid);
      await audit(me.id, u.id, 'Wylogowano ze wszystkich urządzeń');
      return { ok: true };
    });
  }

  function loginFilter(query) {
    const where = ['1=1'], args = [];
    if (query.get('user')) { where.push('l.user_id = ?'); args.push(Number(query.get('user')) || 0); }
    const r = query.get('result');
    if (r === 'failed') where.push(`l.result <> 'ok'`);
    else if (Object.hasOwn(RESULTS, r)) { where.push('l.result = ?'); args.push(r); }
    if (T.isDate(query.get('from'))) { where.push('l.at >= ?'); args.push(T.at(query.get('from'), '00:00')); }
    if (T.isDate(query.get('to'))) { where.push('l.at < ?'); args.push(T.at(T.addDays(query.get('to'), 1), '00:00')); }
    return [`FROM logins l LEFT JOIN users u ON u.id = l.user_id WHERE ${where.join(' AND ')}`, args];
  }
  async function listLogins({ query }) {
    const [sql, args] = loginFilter(query), page = Math.max(0, parseInt(query.get('page')) || 0), limit = query.get('all') ? 5000 : 50;
    return {
      rows: (await db.all(`SELECT l.*, u.name ${sql} ORDER BY l.at DESC, l.id DESC LIMIT ${limit} OFFSET ${page * limit}`, ...args)),
      total: (await db.get(`SELECT COUNT(*) n ${sql}`, ...args)).n, page,
      sessions: (await db.all(`SELECT s.id, s.user_id, u.name, s.created_at, s.seen_at, s.ip, s.ua FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.seen_at > ? AND s.created_at > ? ORDER BY s.seen_at DESC`, Date.now() - SESSION_IDLE, Date.now() - SESSION_MAX)),
      keep_days: LOGIN_LOG_DAYS,
    };
  }

  async function saveSchool({ me, body, params }) {
    const name = need(body.name, 60, 'Nazwa szkoły'), id = Number(params?.[0]) || 0;
    if (await db.get('SELECT 1 FROM departments WHERE name = ? AND id <> ?', name, id)) fail('Szkoła o tej nazwie już jest na liście.', 409);
    if (id) {
      if (!(await db.run('UPDATE departments SET name = ?, active = ? WHERE id = ?', name, body.active ? 1 : 0, id)).changes) fail('Nie ma takiej szkoły.', 404);
    } else await db.run('INSERT INTO departments (name) VALUES (?)', name);
    await audit(me.id, null, id ? 'Zmieniono szkołę' : 'Dodano szkołę', name + (id && !body.active ? ' (ukryta)' : ''));
    return { ok: true };
  }
  // Przy szkole widać, kto akceptuje, i loginy z paczki, które czekają na założenie konta.
  const listSchools = () => db.all(`SELECT d.*, (SELECT group_concat(u.name, ', ') FROM approvers a JOIN users u ON u.id = a.user_id WHERE a.department_id = d.id AND u.blocked_at IS NULL) approvers,
    (SELECT group_concat(login, ', ') FROM approver_rules r WHERE r.department_id = d.id) waiting FROM departments d ORDER BY d.id`);
  const listClosures = () => db.all('SELECT * FROM closures ORDER BY date_from');
  async function addClosure({ me, body }) {
    const name = need(body.name, 100, 'Powód'), from = body.date_from, to = body.date_to || from;
    if (!T.isDate(from) || !T.isDate(to) || to < from) fail('Data końcowa musi być taka sama lub późniejsza niż początkowa.');
    if (to > T.addDays(from, 100)) fail('Jedna przerwa może trwać najwyżej 100 dni.');
    await db.run('INSERT INTO closures (date_from,date_to,name) VALUES (?,?,?)', from, to, name);
    await audit(me.id, null, 'Dodano dni wolne', `${from} do ${to}: ${name}`);
    return { ok: true };
  }
  async function deleteClosure({ me, params }) {
    const c = await db.get('SELECT * FROM closures WHERE id = ?', Number(params[0])) || fail('Tych dni wolnych już nie ma.', 404);
    await db.run('DELETE FROM closures WHERE id = ?', c.id);
    await audit(me.id, null, 'Usunięto dni wolne', `${c.date_from} do ${c.date_to}: ${c.name}`);
    return { ok: true };
  }
  async function saveCompany({ me, body }) {
    const name = need(body.company, 100, 'Nazwa szkoły lub zespołu');
    await db.run(`UPDATE settings SET value = ? WHERE key = 'company'`, name);
    await audit(me.id, null, 'Zmieniono nazwę', name);
    return { ok: true };
  }
  const listAudit = async ({ query }) => {
    const page = Math.max(0, parseInt(query.get('page')) || 0);
    return { page, total: (await db.get('SELECT COUNT(*) n FROM audit')).n, rows: (await db.all(`SELECT a.*, x.name actor, t.name target FROM audit a LEFT JOIN users x ON x.id = a.actor_id LEFT JOIN users t ON t.id = a.target_id ORDER BY a.id DESC LIMIT 50 OFFSET ?`, page * 50)) };
  };

  // ---------- trasy ----------
  // Poziom dostępu: 'public', 'pending' (także przed zmianą hasła), 'user', 'admin'.
  const routes = [
    ['GET', '/api/info', 'public', async () => ({ company: await company(), setup: await empty() })],
    ['GET', '/api/salt', 'public', salt],
    ['POST', '/api/setup', 'public', setup],
    ['POST', '/api/login', 'public', login],
    ['GET', '/api/me', 'pending', async ({ me }) => (await profile(me))],
    ['POST', '/api/password', 'pending', changePassword],
    ['POST', '/api/logout', 'pending', async ({ me }) => { await db.run('DELETE FROM sessions WHERE id = ?', me.sid); return { ok: true, cookie: '' }; }],
    ['GET', '/api/card/([\\d-]+)', 'user', getCard],
    ['PUT', '/api/card/([\\d-]+)', 'user', saveCard],
    ['POST', '/api/card/([\\d-]+)/approve', 'user', approveCard],
    ['GET', '/api/report/([\\d-]+)', 'user', report],
    ['POST', '/api/admin/import', 'admin', importUsers],
    ['GET', '/api/admin/users', 'admin', listUsers],
    ['POST', '/api/admin/users', 'admin', createUser],
    ['PUT', '/api/admin/users/(\\d+)', 'admin', updateUser],
    ['POST', '/api/admin/users/(\\d+)/block', 'admin', blockUser],
    ['POST', '/api/admin/users/(\\d+)/unblock', 'admin', unblockUser],
    ['POST', '/api/admin/users/(\\d+)/reset', 'admin', resetPassword],
    ['POST', '/api/admin/users/(\\d+)/logout', 'admin', endSessions],
    ['GET', '/api/admin/logins', 'admin', listLogins],
    ['GET', '/api/admin/schools', 'admin', () => listSchools()],
    ['POST', '/api/admin/schools', 'admin', saveSchool],
    ['PUT', '/api/admin/schools/(\\d+)', 'admin', saveSchool],
    ['GET', '/api/admin/closures', 'admin', () => listClosures()],
    ['POST', '/api/admin/closures', 'admin', addClosure],
    ['DELETE', '/api/admin/closures/(\\d+)', 'admin', deleteClosure],
    ['PUT', '/api/admin/company', 'admin', saveCompany],
    ['GET', '/api/admin/audit', 'admin', listAudit],
  ].map(([method, path, access, fn]) => ({ method, re: new RegExp(`^${path}$`), access, fn }));

  // Żądanie: { method, path, query, cookie, site, type, ip, ua, secure, body() }.
  // Odpowiedź: { status, headers, body }.
  async function api(req) {
    const headers = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Type': 'application/json; charset=utf-8' };
    try {
      const route = routes.find(r => r.method === req.method && r.re.test(req.path)) || fail('Nie ma takiego adresu.', 404);
      const write = req.method !== 'GET';
      // SameSite=Strict, JSON i ten nagłówek razem blokują żądania z obcych stron.
      if (write && ['cross-site', 'same-site'].includes(req.site)) fail('Niedozwolone źródło żądania.', 403);
      const ctx = { query: req.query, params: route.re.exec(req.path).slice(1), ip: req.ip.slice(0, 45), ua: req.ua.slice(0, 300) };
      const authorize = async () => {
        ctx.me = (await currentSession(req.cookie)) || fail('Sesja wygasła. Zaloguj się ponownie.', 401);
        if (route.access !== 'pending' && ctx.me.must_change) fail('Najpierw ustaw własne hasło.', 403);
        if (route.access === 'admin' && ctx.me.role !== 'admin') fail('Ta część jest tylko dla administratora.', 403);
      };
      if (route.access !== 'public') await authorize();
      if (write) {
        if (!/^application\/json\b/.test(req.type)) fail('Wymagany format JSON.', 415);
        ctx.body = parse(await readLimited(req.body()));
        // Konto mogło zostać zablokowane, zanim dotarła treść żądania.
        if (route.access !== 'public') await authorize();
      }
      const out = await route.fn(ctx);
      if (out?.raw !== undefined) return { status: 200, headers, body: out.raw };
      let data = out;
      if (out?.cookie !== undefined) {
        const { cookie, ...rest } = out;
        data = rest;
        headers['Set-Cookie'] = `sid=${cookie}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${cookie ? SESSION_MAX / 1000 : 0}${req.secure ? '; Secure' : ''}`;
      }
      return { status: 200, headers, body: JSON.stringify(data) };
    } catch (e) {
      if (!e.status) console.error(e);
      return { status: e.status || 500, headers, body: JSON.stringify({ error: e.status ? e.message : 'Coś się zepsuło po stronie serwera. Spróbuj ponownie za chwilę.' }) };
    }
  }

  async function readLimited(stream) {
    const decoder = new TextDecoder();
    let size = 0, raw = '';
    for await (const c of stream || []) {
      if ((size += c.length) > 65_536) fail('Za duże żądanie.', 413);
      raw += decoder.decode(c, { stream: true });
    }
    return raw + decoder.decode();
  }
  function parse(raw) {
    try {
      const v = JSON.parse(raw || '{}');
      if (v && typeof v === 'object' && !Array.isArray(v)) return v;
    } catch { /* niżej */ }
    return fail('Nieprawidłowe dane.');
  }

  return api;
}
