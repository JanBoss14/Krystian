import { Buffer } from 'node:buffer';
import * as T from './time.js';
import { storeKey, saltOf, verifyKey, sameSecret, fakeSalt, newToken, hashToken } from './auth.js';

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const SESSION_IDLE = 12 * HOUR, SESSION_MAX = 7 * DAY;
const THROTTLE = 15 * MIN, TRIES_PER_LOGIN = 5, TRIES_PER_IP = 30;
const MAX_PUNCH = 16 * HOUR, MIN_REST = 11 * HOUR;
const KINDS = { praca: 'Praca', urlop: 'Urlop', chorobowe: 'Zwolnienie lekarskie', inna: 'Inna nieobecność' };
const RESULTS = { ok: 'Zalogowano', wrong: 'Błędne hasło', unknown: 'Nieznany login', blocked: 'Konto zablokowane', throttled: 'Za dużo prób' };
const STATUSES = { open: 'W trakcie', submitted: 'Czeka na zatwierdzenie', approved: 'Zatwierdzona', returned: 'Do poprawy' };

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
const hm = m => `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`;

// Cała logika aplikacji, wspólna dla Node.js i Cloudflare. Adaptery (node.js,
// worker.js) dostarczają bazę i zamieniają żądania HTTP na wywołania api().
export async function createApp({ db, setupCode, loginLogDays = 365 }) {
  const LOGIN_LOG_DAYS = loginLogDays;
  const empty = () => !db.get('SELECT 1 FROM users LIMIT 1');
  db.run(`INSERT OR IGNORE INTO settings VALUES ('salt_secret', ?)`, newToken());
  const saltSecret = db.get(`SELECT value FROM settings WHERE key = 'salt_secret'`).value;
  const dummy = storeKey('x', newToken());

  const cleanup = () => {
    db.run('DELETE FROM logins WHERE at < ?', Date.now() - LOGIN_LOG_DAYS * DAY);
    db.run('DELETE FROM sessions WHERE created_at < ? OR seen_at < ?', Date.now() - SESSION_MAX, Date.now() - SESSION_IDLE);
  };
  cleanup();

  const audit = (actor, target, action, detail = '') =>
    db.run('INSERT INTO audit (at,actor_id,target_id,action,detail) VALUES (?,?,?,?,?)', Date.now(), actor, target, action, detail);
  const getUser = id => db.get('SELECT * FROM users WHERE id = ?', Number(id) || 0) || fail('Nie ma takiego użytkownika.', 404);
  const company = () => db.get(`SELECT value FROM settings WHERE key = 'company'`).value;
  const profile = u => ({ id: u.id, login: u.login, name: u.name, role: u.role, daily_norm: u.daily_norm, start_date: u.start_date, must_change: !!u.must_change, company: company() });

  // ---------- logowanie ----------

  const readKey = k => typeof k === 'string' && /^[\w-]{43}$/.test(k) ? k : fail('Nieprawidłowe dane logowania. Odśwież stronę i spróbuj ponownie.');
  const readCredentials = ({ salt, key }) => {
    if (typeof salt !== 'string' || !/^[\w-]{22}$/.test(salt)) fail('Nieprawidłowe dane hasła. Odśwież stronę i spróbuj ponownie.');
    return storeKey(salt, readKey(key));
  };
  function salt({ query }) {
    const name = (query.get('login') || '').trim().slice(0, 60);
    const user = db.get('SELECT pass_hash FROM users WHERE login = ?', name);
    return { salt: user ? saltOf(user.pass_hash) : fakeSalt(saltSecret, name) };
  }

  // Pierwsze uruchomienie: konto administratora zakłada osoba, która zna kod startowy.
  function setup({ body, ip, ua }) {
    if (!empty()) fail('Aplikacja jest już skonfigurowana. Zaloguj się.', 409);
    if (!setupCode) fail('Brak kodu startowego. Ustaw sekret SETUP_CODE w Cloudflare i spróbuj ponownie.', 503);
    const log = result => db.run('INSERT INTO logins (at,login,result,ip,ua) VALUES (?,?,?,?,?)', Date.now(), 'kod startowy', result, ip, ua);
    if (db.get(`SELECT COUNT(*) n FROM logins WHERE login = 'kod startowy' AND at > ?`, Date.now() - THROTTLE).n >= 10) fail('Za dużo nieudanych prób. Spróbuj ponownie za 15 minut.', 429);
    if (!sameSecret(String(body.code ?? '').trim(), setupCode.trim())) { log('wrong'); fail('Kod startowy się nie zgadza.', 401); }
    const hash = readCredentials(body), name = need(body.name, 100, 'Imię i nazwisko'), firm = need(body.company, 100, 'Nazwa firmy');
    return db.tx(() => {
      const id = Number(db.run(`INSERT INTO users (login,name,role,start_date,pass_hash,must_change,created_at) VALUES ('admin',?,'admin',?,?,0,?)`, name, T.today(), hash, Date.now()).lastInsertRowid);
      db.run(`UPDATE settings SET value = ? WHERE key = 'company'`, firm);
      audit(id, id, 'Uruchomiono aplikację');
      return { ...profile(getUser(id)), cookie: startSession(id, ip, ua) };
    });
  }

  function login({ body, ip, ua }) {
    const name = typeof body.login === 'string' ? body.login.trim().slice(0, 60) : '';
    const key = readKey(body.key);
    if (!name) fail('Wpisz login i hasło.');
    const user = db.get('SELECT * FROM users WHERE login = ?', name);
    // W polu loginu ludzie czasem wpisują hasło, więc nieznanych wartości nie zapisujemy w całości.
    const shown = user ? user.login : `${name.slice(0, 2)}•••`;
    const now = Date.now(), since = now - THROTTLE;
    const lastOk = user ? db.get(`SELECT MAX(at) t FROM logins WHERE user_id = ? AND ip = ? AND result = 'ok'`, user.id, ip).t || 0 : 0;
    const perLogin = db.get(`SELECT COUNT(*) n FROM logins WHERE login = ? AND ip = ? AND at > ? AND result IN ('wrong','unknown')`, shown, ip, Math.max(since, lastOk)).n;
    const perIp = db.get(`SELECT COUNT(*) n FROM logins WHERE ip = ? AND at > ? AND result IN ('wrong','unknown')`, ip, since).n;
    const log = result => db.run('INSERT INTO logins (at,user_id,login,result,ip,ua) VALUES (?,?,?,?,?,?)', now, user?.id ?? null, shown, result, ip, ua);
    if (perLogin >= TRIES_PER_LOGIN || perIp >= TRIES_PER_IP) {
      log('throttled');
      fail('Za dużo nieudanych prób. Spróbuj ponownie za 15 minut.', 429);
    }
    if (!verifyKey(key, user?.pass_hash || dummy) || !user) {
      log(user ? 'wrong' : 'unknown');
      fail('Login lub hasło się nie zgadza.', 401);
    }
    if (user.blocked_at) {
      log('blocked');
      fail('To konto jest zablokowane. Skontaktuj się z administratorem.', 403);
    }
    log('ok');
    return { ...profile(user), cookie: startSession(user.id, ip, ua) };
  }

  function startSession(userId, ip, ua) {
    const token = newToken(), now = Date.now();
    db.run('INSERT INTO sessions (token_hash,user_id,created_at,seen_at,ip,ua) VALUES (?,?,?,?,?,?)', hashToken(token), userId, now, now, ip, ua);
    return token;
  }

  function currentSession(cookie) {
    const token = /(?:^|;\s*)sid=([\w-]+)/.exec(cookie || '')?.[1];
    if (!token) return null;
    const now = Date.now();
    const s = db.get(`SELECT s.id sid, s.created_at screated, s.seen_at, u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?`, hashToken(token));
    if (!s || s.blocked_at || now - s.screated > SESSION_MAX || now - s.seen_at > SESSION_IDLE) return null;
    if (now - s.seen_at > MIN) db.run('UPDATE sessions SET seen_at = ? WHERE id = ?', now, s.sid);
    return s;
  }

  function changePassword({ me, body, ip, ua }) {
    // Ten sam limit prób co przy logowaniu, na wypadek przejętej sesji.
    const tries = db.get(`SELECT COUNT(*) n FROM logins WHERE user_id = ? AND result = 'wrong' AND at > ?`, me.id, Date.now() - THROTTLE).n;
    if (tries >= TRIES_PER_LOGIN * 2) fail('Za dużo nieudanych prób. Spróbuj ponownie za 15 minut.', 429);
    if (!verifyKey(readKey(body.current), me.pass_hash)) {
      db.run(`INSERT INTO logins (at,user_id,login,result,ip,ua) VALUES (?,?,?,'wrong',?,?)`, Date.now(), me.id, me.login, ip, ua);
      fail('Obecne hasło się nie zgadza.');
    }
    const hash = readCredentials(body);
    return db.tx(() => {
      db.run('UPDATE users SET pass_hash = ?, must_change = 0 WHERE id = ?', hash, me.id);
      db.run('DELETE FROM sessions WHERE user_id = ?', me.id);
      audit(me.id, me.id, 'Zmiana własnego hasła');
      return { ok: true, cookie: startSession(me.id, ip, ua) };
    });
  }

  // ---------- karta godzin ----------

  const subject = (me, id) => {
    if (!id || Number(id) === me.id) return me;
    if (me.role !== 'admin') fail('Nie masz dostępu do tej karty.', 403);
    return getUser(id);
  };
  const monthStatus = (userId, ym) => db.get('SELECT status, comment, changed_at FROM months WHERE user_id = ? AND month = ?', userId, ym) || { status: 'open', comment: '', changed_at: null };
  function assertEditable(me, userId, date) {
    const { status } = monthStatus(userId, date.slice(0, 7));
    if (status === 'approved') fail('Ta karta jest zatwierdzona. Administrator musi ją najpierw otworzyć.', 409);
    if (status === 'submitted' && me.id === userId) fail('Karta czeka na zatwierdzenie. Poproś administratora o zwrot do poprawy.', 409);
  }

  const byDay = rows => {
    const map = new Map();
    for (const r of rows) map.has(r.date) ? map.get(r.date).push(r) : map.set(r.date, [r]);
    return map;
  };

  // Jeden miesiąc jednej osoby. `each` dostaje kolejne dni; zestawienie zespołu
  // go pomija i liczy same sumy.
  function summarize(user, ym, byDate, now, each) {
    const sum = { work: 0, absence: 0, over: 0, missing: 0, warnings: 0 };
    let prevEnd = null;
    // Dzień przed miesiącem jest potrzebny do sprawdzenia odpoczynku.
    for (const e of byDate.get(T.addDays(`${ym}-01`, -1)) || []) if (e.end_ts) prevEnd = Math.max(prevEnd ?? 0, e.end_ts);
    for (const day of T.calendar(ym)) {
      const { date, weekday, holiday, workday } = day, entries = byDate.get(date) || [], warnings = [];
      let worked = 0, absent = 0, open = false, first = null, last = 0;
      for (const e of entries) {
        if (e.kind !== 'praca') { absent += e.minutes; continue; }
        worked += e.minutes;
        first ??= e.start_ts;
        if (e.end) last = Math.max(last, e.end_ts); else open = true;
      }
      const over = Math.max(0, worked - (workday ? Math.max(0, user.daily_norm - absent) : 0));
      if (open) warnings.push('Brak godziny wyjścia');
      if (first !== null) {
        if (prevEnd && first - prevEnd < MIN_REST) warnings.push('Odpoczynek od poprzedniego dnia krótszy niż 11 h');
        if (!workday) warnings.push(holiday ? 'Praca w święto' : weekday === 0 ? 'Praca w niedzielę' : 'Praca w sobotę');
        prevEnd = last || null;
      }
      const missing = workday && !entries.length && date < now && date >= user.start_date;
      sum.work += worked; sum.absence += absent; sum.over += over;
      sum.missing += missing; sum.warnings += warnings.length;
      each?.({ date, weekday, holiday, workday, worked, absent, over, missing, warnings, entries });
    }
    const nominal = T.monthNorm(ym, user.daily_norm, user.start_date);
    // Usprawiedliwiona nieobecność obniża wymiar czasu pracy (art. 130 § 3 k.p.).
    const norm = Math.max(0, nominal - sum.absence);
    return { ...sum, nominal, norm, balance: sum.work - norm };
  }

  function monthData(user, ym) {
    const before = T.addDays(`${ym}-01`, -1), now = T.today(), days = [];
    const byDate = byDay(db.all(`SELECT e.id, e.date, e.kind, e.start, e.end, e.start_ts, e.end_ts, e.break_min, e.minutes, e.project_id, p.name project, e.note
      FROM entries e LEFT JOIN projects p ON p.id = e.project_id WHERE e.user_id = ? AND e.date BETWEEN ? AND ? ORDER BY e.date, e.start_ts`, user.id, before, `${ym}-31`));
    const summary = summarize(user, ym, byDate, now, d => days.push(d));
    const spill = (byDate.get(before) || []).filter(e => e.end && e.end < e.start).map(e => e.end);
    return { user: { id: user.id, name: user.name, position: user.position, daily_norm: user.daily_norm, start_date: user.start_date },
      month: ym, today: now, days, spill, ...monthStatus(user.id, ym), summary };
  }

  function projectId(v, keep) {
    if (v === null || v === undefined || v === '') return null;
    const p = db.get('SELECT * FROM projects WHERE id = ?', Number(v) || 0);
    if (!p || (!p.active && p.id !== keep)) fail('Wybierz projekt z listy.');
    return p.id;
  }

  function readWork(user, body, old) {
    const { date, start } = body;
    if (!T.isDate(date)) fail('Podaj prawidłową datę.');
    if (date > T.today()) fail('Godzin pracy nie można wpisać z wyprzedzeniem.');
    if (date < user.start_date) fail(`Zatrudnienie zaczyna się ${user.start_date}. Wcześniejszych dni nie można uzupełniać.`);
    if (!T.isTime(start)) fail('Podaj godzinę rozpoczęcia.');
    if (!T.isTime(body.end)) fail('Podaj godzinę zakończenia.');
    if (start === body.end) fail('Początek i koniec pracy nie mogą być takie same.');
    const [from, to] = T.span(date, start, body.end);
    const brk = Number(body.break_min || 0);
    if (!Number.isInteger(brk) || brk < 0) fail('Przerwę podaj w pełnych minutach.');
    const minutes = Math.round((to - from) / MIN) - brk;
    if (minutes <= 0) fail('Przerwa jest dłuższa niż czas pracy.');
    assertFree(user.id, from, to, old?.id);
    return { date, kind: 'praca', start, end: body.end, start_ts: from, end_ts: to, break_min: brk, minutes,
      project_id: projectId(body.project_id, old?.project_id), note: text(body.note, 300, 'Uwagi') };
  }

  function assertFree(userId, from, to, exceptId = 0) {
    const hit = db.get(`SELECT date, start, end FROM entries WHERE user_id = ? AND kind = 'praca' AND id <> ? AND start_ts < ? AND COALESCE(end_ts, 9e15) > ?`, userId, exceptId, to, from);
    if (hit) fail(`Te godziny nakładają się na wpis ${hit.date}, ${hit.start}–${hit.end || 'trwa'}.`, 409);
  }

  function readAbsence(user, body, date, old) {
    if (!T.isDate(date)) fail('Podaj prawidłową datę.');
    if (date < user.start_date) fail(`Zatrudnienie zaczyna się ${user.start_date}. Wcześniejszych dni nie można uzupełniać.`);
    if (date > T.addDays(T.today(), 400)) fail('Nieobecność można wpisać najwyżej na rok naprzód.');
    if (!T.isWorkday(date)) fail('To dzień wolny, więc nie trzeba wpisywać nieobecności.');
    const minutes = body.minutes ? Number(body.minutes) : user.daily_norm;
    const taken = db.get(`SELECT COALESCE(SUM(minutes),0) m FROM entries WHERE user_id = ? AND date = ? AND kind <> 'praca' AND id <> ?`, user.id, date, old?.id || 0).m;
    if (!Number.isInteger(minutes) || minutes <= 0) fail('Podaj liczbę godzin nieobecności.');
    if (minutes + taken > user.daily_norm) fail(`${date}: nieobecność przekracza normę dnia (${hm(user.daily_norm)}).`, 409);
    return { date, kind: body.kind, start: null, end: null, start_ts: null, end_ts: null, break_min: 0, minutes, project_id: null, note: text(body.note, 300, 'Uwagi') };
  }

  const describe = e => e.kind === 'praca' ? `${e.date}, ${e.start}–${e.end || 'trwa'}, przerwa ${e.break_min} min` : `${e.date}, ${KINDS[e.kind].toLowerCase()} ${hm(e.minutes)}`;
  const insertEntry = (userId, e) => db.run(`INSERT INTO entries (user_id,date,kind,start,end,start_ts,end_ts,break_min,minutes,project_id,note,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    userId, e.date, e.kind, e.start, e.end, e.start_ts, e.end_ts, e.break_min, e.minutes, e.project_id, e.note, Date.now());

  function addEntry({ me, body }) {
    const user = subject(me, body.user);
    if (!Object.hasOwn(KINDS, body.kind)) fail('Wybierz rodzaj wpisu.');
    return db.tx(() => {
      const list = [];
      if (body.kind === 'praca') list.push(readWork(user, body));
      else {
        const until = body.until || body.date;
        if (!T.isDate(body.date) || !T.isDate(until) || until < body.date) fail('Data końcowa musi być taka sama lub późniejsza niż początkowa.');
        if (until > T.addDays(body.date, 366)) fail('Jednorazowo można wpisać najwyżej rok.');
        for (let d = body.date; d <= until; d = T.addDays(d, 1)) if (d === until && d === body.date || T.isWorkday(d)) list.push(readAbsence(user, body, d));
        if (!list.length) fail('W tym okresie są tylko dni wolne.');
      }
      for (const e of list) {
        assertEditable(me, user.id, e.date);
        insertEntry(user.id, e);
      }
      audit(me.id, user.id, 'Dodano wpis', list.length > 1 ? `${describe(list[0])} do ${list.at(-1).date}` : describe(list[0]));
      return { ok: true, count: list.length };
    });
  }

  function ownEntry(me, id) {
    const e = db.get('SELECT * FROM entries WHERE id = ?', Number(id) || 0);
    if (!e || (e.user_id !== me.id && me.role !== 'admin')) fail('Nie ma takiego wpisu.', 404);
    assertEditable(me, e.user_id, e.date);
    return e;
  }
  function editEntry({ me, body, params }) {
    return db.tx(() => {
      const old = ownEntry(me, params[0]), user = getUser(old.user_id);
      if (!Object.hasOwn(KINDS, body.kind)) fail('Wybierz rodzaj wpisu.');
      const e = body.kind === 'praca' ? readWork(user, body, old) : readAbsence(user, body, body.date, old);
      assertEditable(me, user.id, e.date);
      db.run(`UPDATE entries SET date=?,kind=?,start=?,end=?,start_ts=?,end_ts=?,break_min=?,minutes=?,project_id=?,note=?,updated_at=? WHERE id=?`,
        e.date, e.kind, e.start, e.end, e.start_ts, e.end_ts, e.break_min, e.minutes, e.project_id, e.note, Date.now(), old.id);
      audit(me.id, user.id, 'Zmieniono wpis', `${describe(old)} na ${describe(e)}`);
      return { ok: true };
    });
  }
  function deleteEntry({ me, params }) {
    return db.tx(() => {
      const e = ownEntry(me, params[0]);
      db.run('DELETE FROM entries WHERE id = ?', e.id);
      audit(me.id, e.user_id, 'Usunięto wpis', describe(e));
      return { ok: true };
    });
  }

  const openEntry = id => db.get(`SELECT e.*, p.name project FROM entries e LEFT JOIN projects p ON p.id = e.project_id WHERE e.user_id = ? AND e.kind = 'praca' AND e.end IS NULL`, id);

  function punch({ me, body }) {
    return db.tx(() => {
      const now = Math.floor(Date.now() / MIN) * MIN, date = T.dateOf(now), time = T.timeOf(now), open = openEntry(me.id);
      if (body.action === 'in') {
        if (open) fail('Masz już odbite wejście. Najpierw odbij wyjście.', 409);
        if (date < me.start_date) fail('Zatrudnienie jeszcze się nie zaczęło.');
        assertEditable(me, me.id, date);
        assertFree(me.id, now, now + 1);
        insertEntry(me.id, { date, kind: 'praca', start: time, end: null, start_ts: now, end_ts: null, break_min: 0, minutes: 0, project_id: projectId(body.project_id), note: '' });
        audit(me.id, me.id, 'Odbito wejście', `${date} ${time}`);
      } else if (body.action === 'out') {
        if (!open) fail('Nie ma odbitego wejścia.', 409);
        assertEditable(me, me.id, open.date);
        const length = now - open.start_ts;
        if (length < MIN) fail('Od wejścia nie minęła jeszcze minuta.');
        if (length > MAX_PUNCH) fail(`Wejście z ${open.date} jest otwarte ponad 16 godzin. Otwórz ten dzień i wpisz godzinę wyjścia ręcznie.`, 409);
        assertFree(me.id, open.start_ts, now, open.id);
        db.run('UPDATE entries SET end = ?, end_ts = ?, minutes = ?, updated_at = ? WHERE id = ?', time, now, Math.round(length / MIN), Date.now(), open.id);
        audit(me.id, me.id, 'Odbito wyjście', `${date} ${time}`);
      } else fail('Nieznana operacja.');
      return { ok: true, time };
    });
  }

  const setMonth = (userId, ym, status, comment, by) => db.run(`INSERT INTO months (user_id,month,status,comment,changed_at,changed_by) VALUES (?,?,?,?,?,?)
    ON CONFLICT (user_id,month) DO UPDATE SET status=excluded.status, comment=excluded.comment, changed_at=excluded.changed_at, changed_by=excluded.changed_by`, userId, ym, status, comment, Date.now(), by);
  const month = s => T.isMonth(s) ? s : fail('Nieprawidłowy miesiąc.');

  function submitMonth({ me, params }) {
    const ym = month(params[0]);
    return db.tx(() => {
      const { status } = monthStatus(me.id, ym);
      if (status === 'submitted' || status === 'approved') fail('Ta karta została już wysłana.', 409);
      if (ym > T.today().slice(0, 7)) fail('Ten miesiąc jeszcze się nie zaczął.');
      if (openEntry(me.id)?.date.startsWith(ym)) fail('Jeden z dni nie ma godziny wyjścia. Uzupełnij go przed wysłaniem.', 409);
      if (!db.get('SELECT 1 FROM entries WHERE user_id = ? AND date LIKE ?', me.id, ym + '-%')) fail('Karta jest pusta. Wpisz godziny przed wysłaniem.');
      setMonth(me.id, ym, 'submitted', '', me.id);
      audit(me.id, me.id, 'Wysłano kartę', ym);
      return { ok: true };
    });
  }

  function decideMonth({ me, body, params }) {
    const ym = month(params[0]), user = getUser(body.user);
    return db.tx(() => {
      const { status } = monthStatus(user.id, ym);
      if (body.action === 'approve') {
        if (status !== 'submitted') fail('Zatwierdzić można tylko wysłaną kartę.', 409);
        if (user.id === me.id && db.get(`SELECT 1 FROM users WHERE role = 'admin' AND blocked_at IS NULL AND id <> ?`, me.id)) fail('Własną kartę musi zatwierdzić inny administrator.', 403);
        if (openEntry(user.id)?.date.startsWith(ym)) fail('Jeden z dni nie ma godziny wyjścia.', 409);
        setMonth(user.id, ym, 'approved', '', me.id);
        audit(me.id, user.id, 'Zatwierdzono kartę', ym);
      } else if (body.action === 'return') {
        if (!['submitted', 'approved'].includes(status)) fail('Tej karty nie trzeba zwracać, pracownik może ją edytować.', 409);
        const comment = need(body.comment, 500, 'Co poprawić');
        setMonth(user.id, ym, 'returned', comment, me.id);
        audit(me.id, user.id, 'Zwrócono kartę', `${ym}: ${comment}`);
      } else fail('Nieznana operacja.');
      return { ok: true };
    });
  }

  // ---------- panel administratora ----------

  function team({ params }) {
    const ym = month(params[0]), now = T.today(), none = new Map();
    const perUser = new Map();
    for (const e of db.all('SELECT user_id, date, kind, start_ts, end_ts, end, minutes FROM entries WHERE date BETWEEN ? AND ? ORDER BY date, start_ts', T.addDays(`${ym}-01`, -1), `${ym}-31`)) {
      if (!perUser.has(e.user_id)) perUser.set(e.user_id, new Map());
      const days = perUser.get(e.user_id);
      days.has(e.date) ? days.get(e.date).push(e) : days.set(e.date, [e]);
    }
    const statuses = new Map(db.all('SELECT user_id, status FROM months WHERE month = ?', ym).map(m => [m.user_id, m.status]));
    const rows = db.all('SELECT id, name, position, daily_norm, start_date, blocked_at FROM users WHERE start_date <= ? ORDER BY name COLLATE NOCASE', `${ym}-31`)
      .map(u => ({ id: u.id, name: u.name, position: u.position, blocked: !!u.blocked_at, status: statuses.get(u.id) || 'open', ...summarize(u, ym, perUser.get(u.id) || none, now) }))
      .filter(r => !r.blocked || r.work || r.absence);
    const present = db.all(`SELECT u.id, u.name, e.date, e.start, p.name project FROM entries e JOIN users u ON u.id = e.user_id LEFT JOIN projects p ON p.id = e.project_id WHERE e.kind = 'praca' AND e.end IS NULL ORDER BY e.start_ts`);
    const away = db.all(`SELECT DISTINCT u.id, u.name FROM entries e JOIN users u ON u.id = e.user_id WHERE e.kind <> 'praca' AND e.date = ? AND u.blocked_at IS NULL ORDER BY u.name`, T.today());
    return { month: ym, today: T.today(), rows, present, away };
  }

  const listUsers = () => db.all(`SELECT u.id, u.login, u.name, u.position, u.role, u.daily_norm, u.start_date, u.must_change, u.blocked_at, u.blocked_reason,
    (SELECT MAX(at) FROM logins l WHERE l.user_id = u.id AND l.result = 'ok') last_login,
    (SELECT COUNT(*) FROM sessions s WHERE s.user_id = u.id AND s.seen_at > ? AND s.created_at > ?) sessions
    FROM users u ORDER BY u.blocked_at IS NOT NULL, u.name COLLATE NOCASE`, Date.now() - SESSION_IDLE, Date.now() - SESSION_MAX);

  function readUser(body) {
    const login = need(body.login, 40, 'Login');
    if (!/^[\p{L}\d._@+-]{3,40}$/u.test(login)) fail('Login: od 3 do 40 znaków, bez spacji.');
    if (!['pracownik', 'admin'].includes(body.role)) fail('Wybierz uprawnienia.');
    const norm = Number(body.daily_norm);
    if (!Number.isInteger(norm) || norm < 30 || norm > 480) fail('Norma dzienna musi mieścić się między 0,5 a 8 godzin.');
    if (!T.isDate(body.start_date)) fail('Podaj datę rozpoczęcia pracy.');
    return { login, name: need(body.name, 100, 'Imię i nazwisko'), position: text(body.position, 100, 'Stanowisko'), role: body.role, daily_norm: norm, start_date: body.start_date };
  }
  const uniqueLogin = (login, id = 0) => { if (db.get('SELECT 1 FROM users WHERE login = ? AND id <> ?', login, id)) fail('Ten login jest już zajęty.', 409); };

  // Hasło tymczasowe losuje przeglądarka administratora; serwer go nie zna.
  function createUser({ me, body }) {
    const u = readUser(body), hash = readCredentials(body);
    return db.tx(() => {
      uniqueLogin(u.login);
      const id = Number(db.run('INSERT INTO users (login,name,position,role,daily_norm,start_date,pass_hash,created_at) VALUES (?,?,?,?,?,?,?,?)', u.login, u.name, u.position, u.role, u.daily_norm, u.start_date, hash, Date.now()).lastInsertRowid);
      audit(me.id, id, 'Dodano użytkownika', `${u.login}, ${u.role}`);
      return { id, login: u.login };
    });
  }

  function updateUser({ me, body, params }) {
    return db.tx(() => {
      const old = getUser(params[0]), u = readUser(body);
      uniqueLogin(u.login, old.id);
      if (old.id === me.id && u.role !== 'admin') fail('Nie możesz odebrać uprawnień samemu sobie.', 409);
      const changed = Object.keys(u).filter(k => u[k] !== old[k]);
      if (!changed.length) return { ok: true };
      db.run('UPDATE users SET login=?,name=?,position=?,role=?,daily_norm=?,start_date=? WHERE id=?', u.login, u.name, u.position, u.role, u.daily_norm, u.start_date, old.id);
      const labels = { login: 'login', name: 'imię i nazwisko', position: 'stanowisko', role: 'uprawnienia', daily_norm: 'norma dzienna (min)', start_date: 'początek pracy' };
      audit(me.id, old.id, 'Zmieniono dane użytkownika', changed.map(k => `${labels[k]}: ${old[k] || 'brak'} na ${u[k] || 'brak'}`).join('; '));
      return { ok: true };
    });
  }

  function blockUser({ me, body, params }) {
    return db.tx(() => {
      const u = getUser(params[0]);
      if (u.id === me.id) fail('Nie możesz zablokować własnego konta.', 409);
      if (u.blocked_at) fail('To konto jest już zablokowane.', 409);
      const reason = need(body.reason, 200, 'Powód blokady');
      db.run('UPDATE users SET blocked_at = ?, blocked_reason = ? WHERE id = ?', Date.now(), reason, u.id);
      db.run('DELETE FROM sessions WHERE user_id = ?', u.id);
      audit(me.id, u.id, 'Zablokowano konto', reason);
      return { ok: true };
    });
  }
  function unblockUser({ me, params }) {
    return db.tx(() => {
      const u = getUser(params[0]);
      if (!u.blocked_at) fail('To konto nie jest zablokowane.', 409);
      db.run('UPDATE users SET blocked_at = NULL, blocked_reason = NULL WHERE id = ?', u.id);
      audit(me.id, u.id, 'Odblokowano konto');
      return { ok: true };
    });
  }
  function resetPassword({ me, body, params }) {
    const id = getUser(params[0]).id;
    if (id === me.id) fail('Własne hasło zmienisz w ustawieniach konta.', 409);
    const hash = readCredentials(body);
    return db.tx(() => {
      const u = getUser(id);
      db.run('UPDATE users SET pass_hash = ?, must_change = 1 WHERE id = ?', hash, u.id);
      db.run('DELETE FROM sessions WHERE user_id = ?', u.id);
      audit(me.id, u.id, 'Ustawiono hasło tymczasowe');
      return { login: u.login };
    });
  }
  function endSessions({ me, params }) {
    return db.tx(() => {
      const u = getUser(params[0]);
      db.run('DELETE FROM sessions WHERE user_id = ? AND id <> ?', u.id, me.sid);
      audit(me.id, u.id, 'Wylogowano ze wszystkich urządzeń');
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
  function listLogins({ query }) {
    const [sql, args] = loginFilter(query), page = Math.max(0, parseInt(query.get('page')) || 0);
    return {
      rows: db.all(`SELECT l.*, u.name ${sql} ORDER BY l.at DESC, l.id DESC LIMIT 50 OFFSET ${page * 50}`, ...args),
      total: db.get(`SELECT COUNT(*) n ${sql}`, ...args).n, page,
      sessions: db.all(`SELECT s.id, s.user_id, u.name, s.created_at, s.seen_at, s.ip, s.ua FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.seen_at > ? AND s.created_at > ? ORDER BY s.seen_at DESC`, Date.now() - SESSION_IDLE, Date.now() - SESSION_MAX),
      keep_days: LOGIN_LOG_DAYS,
    };
  }

  // Średnik i przecinek dziesiętny: tak otwiera to polski Excel. Apostrof
  // przed znakiem formuły chroni przed wykonaniem treści wpisanej przez użytkownika.
  const csv = (name, rows) => ({ csv: '\ufeff' + rows.map(r => r.map(v => {
    let s = typeof v === 'number' ? String(v).replace('.', ',') : String(v ?? '');
    if (typeof v !== 'number' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return `"${s.replaceAll('"', '""')}"`;
  }).join(';')).join('\r\n'), name });
  const hours = m => Math.round(m / 60 * 100) / 100;
  const stamp = ts => `${T.dateOf(ts)} ${T.timeOf(ts)}`;

  function exportMonth({ me, params }) {
    const ym = month(params[0]);
    const rows = db.all(`SELECT u.name, u.login, e.*, p.name project, COALESCE(m.status,'open') status FROM entries e JOIN users u ON u.id = e.user_id
      LEFT JOIN projects p ON p.id = e.project_id LEFT JOIN months m ON m.user_id = u.id AND m.month = ? WHERE e.date BETWEEN ? AND ? ORDER BY u.name COLLATE NOCASE, e.date, e.start_ts`, ym, ym + '-01', ym + '-31');
    audit(me.id, null, 'Pobrano zestawienie godzin', ym);
    return csv(`godziny-${ym}.csv`, [['Pracownik', 'Login', 'Data', 'Rodzaj', 'Od', 'Do', 'Przerwa niewliczana (min)', 'Godziny', 'Projekt', 'Uwagi', 'Status karty'],
      ...rows.map(r => [r.name, r.login, r.date, KINDS[r.kind], r.start, r.end, r.break_min, hours(r.minutes), r.project, r.note, STATUSES[r.status]])]);
  }
  function exportLogins({ me, query }) {
    const [sql, args] = loginFilter(query);
    audit(me.id, null, 'Pobrano historię logowań');
    return csv(`logowania-${T.today()}.csv`, [['Czas', 'Użytkownik', 'Login', 'Wynik', 'Adres IP', 'Urządzenie'],
      ...db.all(`SELECT l.*, u.name ${sql} ORDER BY l.at DESC, l.id DESC`, ...args).map(r => [stamp(r.at), r.name, r.login, RESULTS[r.result], r.ip, r.ua])]);
  }

  const projects = () => db.all('SELECT * FROM projects ORDER BY active DESC, name COLLATE NOCASE');
  function saveProject({ me, body, params }) {
    const name = need(body.name, 100, 'Nazwa projektu'), id = Number(params?.[0]) || 0;
    if (db.get('SELECT 1 FROM projects WHERE name = ? AND id <> ?', name, id)) fail('Projekt o tej nazwie już istnieje.', 409);
    if (id) {
      if (!db.run('UPDATE projects SET name = ?, active = ? WHERE id = ?', name, body.active ? 1 : 0, id).changes) fail('Nie ma takiego projektu.', 404);
    } else db.run('INSERT INTO projects (name) VALUES (?)', name);
    audit(me.id, null, id ? 'Zmieniono projekt' : 'Dodano projekt', name + (id && !body.active ? ' (ukryty)' : ''));
    return { ok: true };
  }
  function saveCompany({ me, body }) {
    const name = need(body.company, 100, 'Nazwa firmy');
    db.run(`UPDATE settings SET value = ? WHERE key = 'company'`, name);
    audit(me.id, null, 'Zmieniono nazwę firmy', name);
    return { ok: true };
  }
  const listAudit = ({ query }) => {
    const page = Math.max(0, parseInt(query.get('page')) || 0);
    return { page, total: db.get('SELECT COUNT(*) n FROM audit').n, rows: db.all(`SELECT a.*, x.name actor, t.name target FROM audit a LEFT JOIN users x ON x.id = a.actor_id LEFT JOIN users t ON t.id = a.target_id ORDER BY a.id DESC LIMIT 50 OFFSET ?`, page * 50) };
  };

  // ---------- trasy ----------
  // Poziom dostępu: 'public', 'pending' (także przed zmianą hasła), 'user', 'admin'.
  const routes = [
    ['GET', '/api/info', 'public', () => ({ company: company(), setup: empty() })],
    ['GET', '/api/salt', 'public', salt],
    ['POST', '/api/setup', 'public', setup],
    ['POST', '/api/login', 'public', login],
    ['GET', '/api/me', 'pending', ({ me }) => profile(me)],
    ['POST', '/api/password', 'pending', changePassword],
    ['POST', '/api/logout', 'pending', ({ me }) => { db.run('DELETE FROM sessions WHERE id = ?', me.sid); return { ok: true, cookie: '' }; }],
    ['GET', '/api/month/([\\d-]+)', 'user', ({ me, params, query }) => ({ ...monthData(subject(me, query.get('user')), month(params[0])), projects: projects() })],
    ['GET', '/api/punch', 'user', ({ me }) => ({ open: openEntry(me.id) || null, last_project: db.get(`SELECT project_id FROM entries WHERE user_id = ? AND kind = 'praca' ORDER BY start_ts DESC LIMIT 1`, me.id)?.project_id ?? null, now: Date.now() })],
    ['POST', '/api/punch', 'user', punch],
    ['POST', '/api/entries', 'user', addEntry],
    ['PUT', '/api/entries/(\\d+)', 'user', editEntry],
    ['DELETE', '/api/entries/(\\d+)', 'user', deleteEntry],
    ['POST', '/api/month/([\\d-]+)/submit', 'user', submitMonth],
    ['GET', '/api/admin/team/([\\d-]+)', 'admin', team],
    ['POST', '/api/admin/month/([\\d-]+)', 'admin', decideMonth],
    ['GET', '/api/admin/month/([\\d-]+)/csv', 'admin', exportMonth],
    ['GET', '/api/admin/users', 'admin', listUsers],
    ['POST', '/api/admin/users', 'admin', createUser],
    ['PUT', '/api/admin/users/(\\d+)', 'admin', updateUser],
    ['POST', '/api/admin/users/(\\d+)/block', 'admin', blockUser],
    ['POST', '/api/admin/users/(\\d+)/unblock', 'admin', unblockUser],
    ['POST', '/api/admin/users/(\\d+)/reset', 'admin', resetPassword],
    ['POST', '/api/admin/users/(\\d+)/logout', 'admin', endSessions],
    ['GET', '/api/admin/logins', 'admin', listLogins],
    ['GET', '/api/admin/logins/csv', 'admin', exportLogins],
    ['GET', '/api/admin/projects', 'admin', projects],
    ['POST', '/api/admin/projects', 'admin', saveProject],
    ['PUT', '/api/admin/projects/(\\d+)', 'admin', saveProject],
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
      const authorize = () => {
        ctx.me = currentSession(req.cookie) || fail('Sesja wygasła. Zaloguj się ponownie.', 401);
        if (route.access !== 'pending' && ctx.me.must_change) fail('Najpierw ustaw własne hasło.', 403);
        if (route.access === 'admin' && ctx.me.role !== 'admin') fail('Ta część jest tylko dla administratora.', 403);
      };
      if (route.access !== 'public') authorize();
      if (write) {
        if (!/^application\/json\b/.test(req.type)) fail('Wymagany format JSON.', 415);
        ctx.body = parse(await readLimited(req.body()));
        // Konto mogło zostać zablokowane, zanim dotarła treść żądania.
        if (route.access !== 'public') authorize();
      }
      const out = await route.fn(ctx);
      if (out?.csv !== undefined) return { status: 200, body: out.csv, headers: { ...headers, 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${out.name}"` } };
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
    const chunks = [];
    let size = 0;
    for await (const c of stream || []) {
      if ((size += c.length) > 32_768) fail('Za duże żądanie.', 413);
      chunks.push(c);
    }
    return Buffer.concat(chunks).toString();
  }
  function parse(raw) {
    try {
      const v = JSON.parse(raw || '{}');
      if (v && typeof v === 'object' && !Array.isArray(v)) return v;
    } catch { /* niżej */ }
    return fail('Nieprawidłowe dane.');
  }

  return { api, cleanup, needsSetup: empty() };
}
