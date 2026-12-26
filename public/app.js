import { deriveKey, newCredentials, checkPassword, tempPassword } from './password.js';
import { monthWeeks, round, totals } from './calendar.js';
import { readTable, writeXlsx } from './xlsx.js';

// ---------- narzędzia ----------
class Html { constructor(s) { this.s = s; } toString() { return this.s; } }
const esc = v => String(v).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const out = v => v instanceof Html ? v.s : Array.isArray(v) ? v.map(out).join('') : v === null || v === undefined || v === false ? '' : esc(v);
// Każda wstawiona wartość jest zabezpieczana, chyba że sama powstała z html``.
const html = (parts, ...vals) => new Html(parts.reduce((s, p, i) => s + out(vals[i - 1]) + p));

const $ = (s, r = document) => r.querySelector(s);
const isMonth = s => /^20\d\d-(0[1-9]|1[0-2])$/.test(s || '');
const app = $('#app'), dialog = $('#dialog');
const dirty = new Set(); // niezapisane pola karty
let me = null, users = [], state = {}, tick = 0;

const pad = n => String(n).padStart(2, '0');
const num = n => String(round(n)).replace('.', ',');
const toNum = s => { const n = Number(String(s).trim().replace(',', '.')); return Number.isFinite(n) ? n : NaN; };
const isoToday = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const MONTHS = ['styczeń', 'luty', 'marzec', 'kwiecień', 'maj', 'czerwiec', 'lipiec', 'sierpień', 'wrzesień', 'październik', 'listopad', 'grudzień'];
const DAYS = ['niedziela', 'poniedziałek', 'wtorek', 'środa', 'czwartek', 'piątek', 'sobota'];
const SHORT_DATE = d => `${+d.slice(8)}.${d.slice(5, 7)}`;
const SHORT = ['nd.', 'pn.', 'wt.', 'śr.', 'czw.', 'pt.', 'sob.'];
const monthName = ym => { const s = MONTHS[+ym.slice(5) - 1]; return `${s[0].toUpperCase()}${s.slice(1)} ${ym.slice(0, 4)}`; };
const shiftMonth = (ym, n) => { const d = new Date(+ym.slice(0, 4), +ym.slice(5) - 1 + n, 1); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`; };
const niceDate = d => new Date(`${d}T12:00`).toLocaleDateString('pl-PL', { day: 'numeric', month: 'long', year: 'numeric' });
const when = ts => ts ? new Date(ts).toLocaleString('pl-PL', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : 'nigdy';
const plural = (n, a, b, c) => `${n} ${n === 1 ? a : [2, 3, 4].includes(n % 10) && ![12, 13, 14].includes(n % 100) ? b : c}`;
const RESULTS = { ok: 'Zalogowano', wrong: 'Błędne hasło', unknown: 'Nieznany login', blocked: 'Konto zablokowane', throttled: 'Za dużo prób' };

function device(ua) {
  const os = /iPhone|iPad/.test(ua) ? 'iOS' : /Android/.test(ua) ? 'Android' : /Windows/.test(ua) ? 'Windows' : /Mac OS/.test(ua) ? 'macOS' : /Linux/.test(ua) ? 'Linux' : '';
  const b = /Edg\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /Firefox\/|FxiOS/.test(ua) ? 'Firefox' : /Chrome\/|CriOS/.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : '';
  return [b, os].filter(Boolean).join(', ') || 'Nieznane urządzenie';
}

async function api(method, path, body) {
  let r;
  try {
    r = await fetch('/api' + path, { method, headers: body || method !== 'GET' ? { 'Content-Type': 'application/json' } : {}, body: method === 'GET' ? undefined : JSON.stringify(body || {}) });
  } catch { throw new Error('Brak połączenia z serwerem. Sprawdź internet i spróbuj ponownie.'); }
  const data = await r.json().catch(() => ({}));
  if (r.ok) return data;
  if (r.status === 401 && me && !['/password', '/login'].includes(path)) { me = null; dirty.clear(); dialog.close(); gate(data.error); }
  throw new Error(data.error || 'Nie udało się wykonać tej operacji.');
}

let toastTimer;
function toast(s) { $('#toast').textContent = s; clearTimeout(toastTimer); toastTimer = setTimeout(() => { $('#toast').textContent = ''; }, 5000); }

function openDialog(title, body) {
  dialog.innerHTML = html`<h2 id="dialog-title">${title}</h2>${body}`;
  if (!dialog.open) dialog.showModal();
}

// Formularz: blokuje przycisk na czas zapisu i pokazuje błąd przy polach.
function onSubmit(form, fn) {
  form.addEventListener('submit', async e => {
    e.preventDefault();
    const btn = e.submitter || $('[type=submit]', form), err = $('.error', form);
    if (err) err.textContent = '';
    if (btn) btn.disabled = true;
    try { await fn(Object.fromEntries(new FormData(form)), btn); }
    catch (x) { if (err?.isConnected) err.textContent = x.message; else toast(x.message); }
    finally { if (btn) btn.disabled = false; }
  });
}
const errorBox = html`<p class="error" role="alert"></p>`;
const closeBtn = (t = 'Anuluj') => html`<button type="button" class="btn" data-do="close">${t}</button>`;

function runClock() {
  clearInterval(tick);
  const set = () => { const d = new Date(); document.querySelectorAll('.clock').forEach(c => { c.textContent = `${pad(d.getHours())}:${pad(d.getMinutes())}`; }); };
  set(); tick = setInterval(set, 1000);
}

// ---------- logowanie ----------
async function gate(message = '') {
  let company = '', setup = false;
  try { ({ company, setup } = await api('GET', '/info')); } catch (e) { message = e.message; }
  if (setup) return firstRun();
  document.title = 'Logowanie, Karta godzin';
  app.innerHTML = html`<div class="gate"><main class="ticket">
    <header><div class="clock" aria-hidden="true"></div><h1>Karta godzin</h1><p class="soft">${company}</p></header>
    <form class="form"><p class="error" role="alert">${message}</p>
      <label>Nazwa użytkownika<input name="login" autocomplete="username" autocapitalize="none" spellcheck="false" required></label>
      <label>Hasło<input name="password" type="password" autocomplete="current-password" required></label>
      <button class="btn main" type="submit">Zaloguj się</button>
      <p class="hint">Nie pamiętasz hasła? Administrator nada Ci nowe.</p>
    </form></main></div>`;
  runClock();
  $('input').focus();
  onSubmit($('form', app), async d => { me = await api('POST', '/login', { login: d.login, key: await keyFor(d.login, d.password) }); enter(); });
}
async function keyFor(login, password) {
  const { salt } = await api('GET', `/salt?${new URLSearchParams({ login })}`);
  return deriveKey(password, salt);
}
function firstRun() {
  document.title = 'Pierwsze uruchomienie, Karta godzin';
  app.innerHTML = html`<div class="gate"><main class="ticket"><header><h1>Pierwsze uruchomienie</h1><p class="soft">Załóż konto administratora. Twój login to: admin.</p></header>
    <form class="form">${errorBox}
      <label>Kod startowy<input name="code" type="password" autocomplete="off" required><span class="hint">Ten, który został ustawiony przy wdrożeniu (SETUP_CODE).</span></label>
      <label>Nazwa szkoły lub zespołu<input name="company" maxlength="100" required></label>
      <label>Twoje imię i nazwisko<input name="name" maxlength="100" autocomplete="name" required></label>
      ${nextFields}<button class="btn main" type="submit">Załóż konto</button></form></main></div>`;
  onSubmit($('form', app), async d => {
    if (d.next !== d.again) throw new Error('Hasła różnią się od siebie.');
    checkPassword(d.next, 'admin');
    me = await api('POST', '/setup', { code: d.code, company: d.company, name: d.name, ...await newCredentials(d.next) });
    enter();
  });
}

const nextFields = html`
  <label>Nowe hasło<input name="next" type="password" autocomplete="new-password" minlength="10" required><span class="hint">Co najmniej 10 znaków, bez nazwy użytkownika w środku.</span></label>
  <label>Powtórz nowe hasło<input name="again" type="password" autocomplete="new-password" required></label>`;
const passwordFields = html`<label>Obecne hasło<input name="current" type="password" autocomplete="current-password" required></label>${nextFields}`;
async function savePassword(d) {
  if (d.next !== d.again) throw new Error('Nowe hasła różnią się od siebie.');
  checkPassword(d.next, me.login);
  if (d.next === d.current) throw new Error('Nowe hasło musi się różnić od obecnego.');
  await api('POST', '/password', { current: await keyFor(me.login, d.current), ...await newCredentials(d.next) });
  me = await api('GET', '/me');
}
function firstPassword() {
  app.innerHTML = html`<div class="gate"><main class="ticket"><header><h1>Ustaw własne hasło</h1><p class="soft">Hasło od administratora jest tymczasowe. Nowe będziesz znać tylko Ty.</p></header>
    <form class="form">${errorBox}${passwordFields}<button class="btn main" type="submit">Ustaw hasło</button><button type="button" class="link" data-do="logout">Wyloguj się</button></form></main></div>`;
  onSubmit($('form', app), async d => { await savePassword(d); enter(); });
}
function enter() { me.must_change ? firstPassword() : route(); }

// ---------- szkielet ----------
const NAV = [['karta', 'Moja karta', 'user'], ['raport', 'Raport', 'approver'], ['uzytkownicy', 'Użytkownicy', 'admin'], ['logowania', 'Logowania', 'admin'], ['ustawienia', 'Ustawienia', 'admin']];
const may = level => level === 'user' || me.role === 'admin' || (level === 'approver' && me.approver);
function shell(page, title, content) {
  document.title = `${title}, Karta godzin`;
  app.innerHTML = html`<header class="top"><div class="top-in"><div class="brand">${me.company}</div>
    ${may('approver') && html`<nav aria-label="Główna">${NAV.filter(n => may(n[2])).map(([k, t]) => html`<a href="#/${k}" ${k === page ? html`aria-current="page"` : ''}>${t}</a>`)}</nav>`}
    <div class="me"><span>${me.name}</span><button class="link" data-do="password">Zmień hasło</button><button class="link" data-do="logout">Wyloguj się</button></div>
    </div></header><main>${content}</main>`;
  const nav = $('.top nav'), tab = $('[aria-current]');
  if (tab) nav.scrollLeft = tab.offsetLeft - nav.offsetLeft - 40;
}

let turn = 0, lastHash = '';
async function route() {
  if (!me) return gate();
  if (me.must_change) return firstPassword();
  const [, wanted, a, b] = location.hash.split('/'), start = me.role === 'admin' ? 'raport' : 'karta';
  const page = NAV.some(n => n[0] === wanted && may(n[2])) ? wanted : start, mine = ++turn;
  clearInterval(tick);
  try {
    const draw = await VIEWS[page](...(page === wanted ? [a, b] : []));
    if (mine === turn && me) { dirty.clear(); lastHash = location.hash; draw(); }
  } catch (e) {
    if (mine === turn && me) shell(page, 'Błąd', html`<div class="sheet"><h2>Nie udało się wczytać strony</h2><p>${e.message}</p><p><button class="btn" data-do="reload">Spróbuj ponownie</button></p></div>`);
  }
}
async function refresh() { const y = scrollY; await route(); scrollTo(0, y); }

// ---------- karta godzin ----------
const monthNav = (ym, to, tag = 'h1') => html`<div class="month"><button class="arrow" data-do="go" data-to="${to(shiftMonth(ym, -1))}" aria-label="Poprzedni miesiąc">‹</button>${html([`<${tag}>`])}${monthName(ym)}${html([`</${tag}>`])}<button class="arrow" data-do="go" data-to="${to(shiftMonth(ym, 1))}" aria-label="Następny miesiąc">›</button></div>`;
const key = (date, school) => `${date}|${school}`;
const cellOf = (date, school) => state.cells.get(key(date, school)) || { p: 0, d: 0 };
const cardRows = () => [...state.cells.entries()].map(([k, c]) => ({ date: k.slice(0, 10), school: +k.slice(11), ...c })).filter(r => r.p || r.d);

// Pasek tygodnia: niebieska część to godziny w normie, czerwona ponad normę.
function gauge(w) {
  const max = Math.max(w.norm || 0, w.total, 1), x = n => n / max * 1000, blue = Math.min(w.total, w.norm ?? w.total);
  return html`<svg class="gauge" viewBox="0 0 1000 20" preserveAspectRatio="none" aria-hidden="true"><rect class="rest" width="1000" height="20"/><rect class="ok" width="${x(blue)}" height="20"/>${w.over > 0 && html`<rect class="over" x="${x(blue)}" width="${x(w.over)}" height="20"/>`}</svg>`;
}
const weekSum = w => html`<div class="week-sum">${gauge(w)}<span>P <b>${num(w.p)}</b>, D <b>${num(w.d)}</b>, razem <b>${num(w.total)}</b>${w.norm !== null && html` z normy <b>${num(w.norm)}</b>`}</span>${w.over > 0 && html`<span class="bad">Ponad normę <b>${num(w.over)}</b></span>`}</div>`;
function cardSums() {
  const { m, weeks } = state, t = totals(cardRows(), weeks, m.user.pensum);
  return html`<span>Planowe (P) <b>${num(t.p)}</b></span><span>Doraźne (D) <b>${num(t.d)}</b></span><span>Razem <b>${num(t.total)}</b></span>${t.norm !== null ? html`<span>Norma <b>${num(t.norm)}</b></span><span class="${t.over ? 'bad' : ''}">Ponad normę <b>${num(t.over)}</b></span>` : m.full && html`<span class="soft">Norma tygodniowa nie jest ustawiona</span>`}`;
}
function stampOf() {
  const rows = cardRows(), left = rows.filter(r => !r.approved_at).length;
  if (!rows.length) return '';
  return left ? html`<div class="stamp wait">Do akceptacji<small>${plural(left, 'pole', 'pola', 'pól')} z ${rows.length}</small></div>` : html`<div class="stamp">Zaakceptowana<small>wszystkie godziny</small></div>`;
}

function hoursTable() {
  const { m, weeks, chosen } = state, cols = m.schools.filter(s => chosen.has(s.id)), t = totals(cardRows(), weeks, m.user.pensum);
  if (!cols.length) return html`<p class="empty">Zaznacz szkołę, żeby wpisać godziny.</p>`;
  const editable = s => !m.edit || m.edit.includes(s.id);
  return html`<div class="wrap grid-wrap"><table class="hours"><thead>
    <tr><th rowspan="2" class="day-col">Dzień</th>${cols.map(s => html`<th colspan="3" class="school">${s.name}</th>`)}<th rowspan="2" class="r">Razem</th></tr>
    <tr>${cols.map(() => html`<th class="school"><abbr title="godziny planowe">P</abbr></th><th><abbr title="godziny doraźne">D</abbr></th><th><abbr title="akceptacja">Akc.</abbr></th>`)}</tr></thead>
    ${weeks.map((w, i) => html`<tbody><tr class="week"><th colspan="${cols.length * 3 + 2}" scope="rowgroup"><div class="stick">Tydzień ${i + 1}, ${SHORT_DATE(w.from)}–${SHORT_DATE(w.to)}</div></th></tr>
      ${w.days.map(d => {
        const label = html`<th scope="row" class="day-col"><span class="n">${+d.date.slice(8)}</span> ${SHORT[d.weekday]}</th>`;
        if (!d.inMonth) {
          // Dni sąsiedniego miesiąca zwijamy do jednego wiersza.
          const out = w.days.filter(x => !x.inMonth);
          return d === out[0] && html`<tr class="out"><td colspan="${cols.length * 3 + 2}"><div class="stick">${out.length > 1 ? `${SHORT_DATE(out[0].date)}–${SHORT_DATE(out.at(-1).date)}` : SHORT_DATE(d.date)}: inny miesiąc</div></td></tr>`;
        }
        const some = cols.some(s => { const c = cellOf(d.date, s.id); return c.p || c.d; });
        if (!d.open && !some) return html`<tr class="off">${label}<td colspan="${cols.length * 3 + 1}">${d.reason}</td></tr>`;
        return html`<tr class="${d.open ? '' : 'off'} ${d.weekday % 6 === 0 ? 'weekend' : ''}">${label}${cols.map(s => {
          const c = cellOf(d.date, s.id), k = key(d.date, s.id), who = `${s.name}, ${niceDate(d.date)}`, can = m.approve.includes(s.id);
          const field = t => html`<td class="${t === 'p' ? 'school' : ''}"><input class="hour" inputmode="decimal" autocomplete="off" maxlength="5" data-cell="${k}" data-type="${t}" value="${c[t] ? num(c[t]) : ''}" aria-label="${t === 'p' ? 'Planowe' : 'Doraźne'}, ${who}" ${!editable(s) && html`disabled`}></td>`;
          return html`${field('p')}${field('d')}<td><input type="checkbox" data-approve="${k}" aria-label="Akceptacja, ${who}" title="${c.approved_at ? `Akceptacja: ${c.approved_by}, ${when(c.approved_at)}` : ''}" ${c.approved_at && html`checked`} ${(!can || !(c.p || c.d) || dirty.has(k)) && html`disabled`}></td>`;
        })}<td class="r" data-day="${d.date}"></td></tr>`;
      })}
      <tr class="sum"><td colspan="${cols.length * 3 + 2}"><div class="stick" data-week="${i}">${weekSum(t.weeks[i])}</div></td></tr></tbody>`)}</table></div>`;
}

// Po każdej zmianie przeliczamy sumy bez przerysowywania pól, żeby nie gubić kursora.
function recount() {
  const { m, weeks } = state, rows = cardRows(), t = totals(rows, weeks, m.user.pensum);
  $('#sums').innerHTML = cardSums(); $('#stamp').innerHTML = html`${stampOf()}`;
  document.querySelectorAll('[data-week]').forEach(x => { x.innerHTML = weekSum(t.weeks[x.dataset.week]); });
  document.querySelectorAll('[data-day]').forEach(x => { const n = rows.filter(r => r.date === x.dataset.day).reduce((s, r) => s + r.p + r.d, 0); x.textContent = n ? num(n) : ''; x.classList.toggle('bad', n > 24); });
  document.querySelectorAll('[data-approve]').forEach(x => { const c = state.cells.get(x.dataset.approve); x.checked = !!c?.approved_at; x.disabled = !m.approve.includes(+x.dataset.approve.slice(11)) || !(c?.p || c?.d) || dirty.has(x.dataset.approve); });
  const wait = rows.filter(r => !r.approved_at && m.approve.includes(r.school)).length, bad = $('.hour[aria-invalid]');
  $('#save').disabled = !dirty.size || !!bad;
  $('#save-info').textContent = bad ? 'Popraw pola zaznaczone na czerwono: od 0 do 24, z dokładnością do 0,25.' : dirty.size ? `Niezapisane pola: ${dirty.size}` : '';
  const all = $('#approve-all');
  if (all) { all.disabled = !wait || dirty.size > 0; all.textContent = wait ? `Akceptuj wszystkie (${wait})` : 'Wszystko zaakceptowane'; }
}
function drawTable() { $('#table').innerHTML = hoursTable(); recount(); }

function editHour(input) {
  const { cell: cellId, type } = input.dataset, n = input.value.trim() ? toNum(input.value) : 0;
  const good = n >= 0 && n <= 24 && Number.isInteger(n * 4);
  if (good) input.removeAttribute('aria-invalid'); else { input.setAttribute('aria-invalid', 'true'); return recount(); }
  const was = state.saved.get(cellId) || { p: 0, d: 0 }, now = { ...(state.cells.get(cellId) || { p: 0, d: 0 }), [type]: n };
  const same = now.p === was.p && now.d === was.d;
  state.cells.set(cellId, same ? was : { p: now.p, d: now.d });
  if (same) dirty.delete(cellId); else dirty.add(cellId);
  recount();
}
async function approve(cells, approved) {
  const { m } = state;
  await api('POST', `/card/${m.month}/approve`, { user: m.user.id, approved, cells: cells.map(k => ({ date: k.slice(0, 10), department_id: +k.slice(11), p: state.cells.get(k).p, d: state.cells.get(k).d })) });
  for (const k of cells) { const c = { ...state.cells.get(k), approved_at: approved ? Date.now() : null, approved_by: me.name }; state.cells.set(k, c); state.saved.set(k, c); }
  recount();
}

// ---------- raport ----------
function reportData(r) {
  const weeks = monthWeeks(r.month, r.locked), school = new Map(r.schools.map(s => [s.id, s])), people = new Map();
  for (const [id, login, first, last, email, pensum, blocked] of r.people) people.set(id, { id, login, name: `${last} ${first}`.trim(), email, pensum: r.full ? pensum : null, blocked, rows: [] });
  for (const [user, date, dep, p, d, by, at] of r.rows) people.get(user)?.rows.push({ date, school: school.get(dep), p, d, by, at });
  const list = [...people.values()].sort((a, b) => a.name.localeCompare(b.name, 'pl'));
  for (const p of list) { p.rows.sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : a.school.id - b.school.id); p.sum = totals(p.rows, weeks, p.pensum); p.wait = p.rows.filter(x => !x.at); }
  return { weeks, people: list, schools: r.schools.filter(s => list.some(p => p.rows.some(x => x.school === s)) || s.active) };
}
const blank = n => n === null ? '' : n;
function reportSheets({ people, schools }) {
  const withHours = people.filter(p => p.rows.length), sum = (rows, k) => round(rows.reduce((s, r) => s + r[k], 0)), only = (p, s) => p.rows.filter(r => r.school === s);
  return [
    { name: 'Szkoły', head: ['Szkoła', 'Pracownicy', 'P', 'D', 'Razem', 'W tym zaakceptowane'], rows: schools.map(s => { const rows = withHours.flatMap(p => only(p, s)); return [s.name, withHours.filter(p => only(p, s).length).length, sum(rows, 'p'), sum(rows, 'd'), round(sum(rows, 'p') + sum(rows, 'd')), round(rows.filter(r => r.at).reduce((n, r) => n + r.p + r.d, 0))]; }) },
    { name: 'Pracownicy', head: ['Pracownik', 'Nazwa użytkownika', 'E-mail', ...schools.flatMap(s => [`${s.name} P`, `${s.name} D`]), 'Razem P', 'Razem D', 'Razem', 'Norma tygodniowa', 'Norma w miesiącu', 'Ponad normę'],
      rows: withHours.map(p => [p.name, p.login, p.email, ...schools.flatMap(s => [sum(only(p, s), 'p'), sum(only(p, s), 'd')]), p.sum.p, p.sum.d, p.sum.total, blank(p.pensum), blank(p.sum.norm), blank(p.sum.over)]) },
    { name: 'Tygodnie', head: ['Pracownik', 'Nazwa użytkownika', 'Tydzień od', 'Tydzień do', 'P', 'D', 'Razem', 'Norma', 'Ponad normę'], rows: withHours.flatMap(p => p.sum.weeks.filter(w => w.total).map(w => [p.name, p.login, w.from, w.to, w.p, w.d, w.total, blank(w.norm), blank(w.over)])) },
    { name: 'Dni', head: ['Pracownik', 'Nazwa użytkownika', 'Data', 'Dzień tygodnia', 'Szkoła', 'P', 'D', 'Akceptacja', 'Data akceptacji'], rows: withHours.flatMap(p => p.rows.map(r => [p.name, p.login, r.date, DAYS[new Date(`${r.date}T12:00`).getDay()], r.school.name, r.p, r.d, r.at ? r.by : 'czeka', r.at ? when(r.at) : ''])) },
    { name: 'Akceptacje', head: ['Pracownik', 'Szkoła', 'Wpisy', 'Zaakceptowane', 'Status'], rows: withHours.flatMap(p => schools.map(s => [s, only(p, s)]).filter(([, rows]) => rows.length).map(([s, rows]) => { const ok = rows.filter(r => r.at).length; return [p.name, s.name, rows.length, ok, ok === rows.length ? 'Zaakceptowane' : 'Czeka']; })) },
  ];
}
function download(name, sheets) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(writeXlsx(sheets)); a.download = name;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
}

const VIEWS = {
  async karta(ym, uid) {
    if (!isMonth(ym)) ym = isoToday().slice(0, 7);
    const m = await api('GET', `/card/${ym}${uid && +uid !== me.id ? `?user=${+uid}` : ''}`);
    return () => {
      const cells = new Map(m.rows.map(r => [key(r.date, r.department_id), { p: r.p, d: r.d, approved_at: r.approved_at, approved_by: r.approved_by }]));
      // Od razu zaznaczone są szkoły z tego i poprzedniego miesiąca.
      const chosen = new Set(m.recent), pick = m.schools.filter(s => (s.active || chosen.has(s.id)) && (!m.edit || m.edit.includes(s.id)));
      state = { m, cells, saved: new Map(cells), weeks: monthWeeks(m.month, m.locked), chosen };
      const link = x => `#/karta/${x}${m.own ? '' : `/${m.user.id}`}`, name = id => m.schools.find(s => s.id === id)?.name;
      const waiting = pick.map(s => [s, m.approvers.filter(a => a.department_id === s.id).map(a => a.name)]);
      shell(m.own ? 'karta' : 'raport', m.own ? 'Moja karta' : m.user.name, html`
        ${!m.own && html`<div class="head"><div><h1>${m.user.name}</h1><p class="soft">${[m.user.login, m.user.email].filter(Boolean).join(', ')}</p></div><a class="btn noprint" href="#/raport/${m.month}">Wróć do raportu</a></div>`}
        <section class="sheet card"><div class="card-head"><div>${monthNav(m.month, link, m.own ? 'h1' : 'h2')}<div class="sums" id="sums"></div></div><div id="stamp"></div></div>
          <fieldset class="schools noprint"><legend>${m.own ? 'W których szkołach masz godziny?' : 'Szkoły'}</legend>${pick.map(s => html`<label class="chip"><input type="checkbox" data-school="${s.id}" ${chosen.has(s.id) && html`checked`}>${s.name}</label>`)}</fieldset>
          <p class="soft noprint">P to godziny planowe, D doraźne. Akceptację (Akc.) zaznacza osoba odpowiedzialna za szkołę. Zmiana godzin cofa akceptację tego dnia.</p>
          <div id="table"></div>
          <div class="save-bar noprint"><button class="btn main" id="save" data-do="save-card">Zapisz kartę</button>${m.approve.length > 0 && html`<button class="btn" id="approve-all" data-do="approve-all"></button>`}<span id="save-info" role="status"></span><button class="btn small" data-do="print">Drukuj</button></div></section>
        ${m.own && waiting.length > 0 && html`<section class="noprint"><h2>Kto akceptuje godziny</h2><ul class="plain">${waiting.map(([s, who]) => html`<li><strong>${s.name}</strong>: ${who.join(', ') || 'nikt jeszcze nie jest przypisany'}</li>`)}</ul></section>`}
        ${m.changes.length > 0 && html`<section class="sheet"><h2>Korekty</h2><div class="wrap"><table><thead><tr><th>Kiedy</th><th>Kto</th><th>Dzień</th><th>Szkoła</th><th>Było</th><th>Jest</th></tr></thead><tbody>${m.changes.map(c => html`<tr><td class="num">${when(c.at)}</td><td>${c.actor}</td><td>${niceDate(c.date)}</td><td>${name(c.department_id)}</td><td class="num">P ${num(c.old_p)}, D ${num(c.old_d)}</td><td class="num">P ${num(c.new_p)}, D ${num(c.new_d)}</td></tr>`)}</tbody></table></div></section>`}`);
      drawTable();
    };
  },

  async raport(ym) {
    if (!isMonth(ym)) ym = isoToday().slice(0, 7);
    const r = await api('GET', `/report/${ym}`);
    return () => {
      const data = reportData(r), busy = data.people.filter(p => p.rows.length), mine = p => p.wait.some(x => r.approve.includes(x.school.id));
      state = { report: data, month: ym };
      const total = k => num(busy.reduce((s, p) => s + (p.sum[k] || 0), 0)), forMe = busy.filter(mine).length;
      shell('raport', 'Raport miesięczny', html`
        <div class="head">${monthNav(ym, x => `#/raport/${x}`)}<button class="btn main" data-do="excel" ${!busy.length && html`disabled`}>Pobierz raport Excel</button></div>
        <div class="sums"><span>Osoby z godzinami <b>${busy.length}</b></span><span>Planowe (P) <b>${total('p')}</b></span><span>Doraźne (D) <b>${total('d')}</b></span><span>Razem <b>${total('total')}</b></span>${r.full && html`<span class="bad">Ponad normę <b>${total('over')}</b></span>`}</div>
        <section class="sheet"><h2>${r.approve.length ? forMe ? `${plural(forMe, 'karta czeka', 'karty czekają', 'kart czeka')} na Twoją akceptację` : 'Nic nie czeka na Twoją akceptację' : 'Karty pracowników'}</h2>
          <form class="filters noprint"><label>Szukaj<input type="search" name="q" placeholder="Nazwisko lub nazwa użytkownika"></label>
            <label>Szkoła<select name="school"><option value="">Wszystkie</option>${data.schools.map(s => html`<option value="${s.id}">${s.name}</option>`)}</select></label>
            <label>Pokaż<select name="show"><option value="busy">Osoby z godzinami</option><option value="wait">Czekające na akceptację</option><option value="over">Z godzinami ponad normę</option>${me.role === 'admin' && html`<option value="none">Bez wpisanych godzin</option>`}</select></label></form>
          <div class="wrap"><table id="people"><thead><tr><th>Pracownik</th><th>Szkoły</th><th class="r">P</th><th class="r">D</th><th class="r">Razem</th>${r.full && html`<th class="r">Norma</th><th class="r">Ponad normę</th>`}<th>Akceptacja</th></tr></thead><tbody></tbody></table></div><p class="empty" id="none"></p></section>`);
      const form = $('.filters'), draw = () => {
        const f = Object.fromEntries(new FormData(form)), q = f.q.trim().toLowerCase();
        const rows = data.people.filter(p => `${p.name} ${p.login}`.toLowerCase().includes(q)
          && (f.show === 'none' ? !p.rows.length && !p.blocked : p.rows.length && (f.show !== 'wait' || p.wait.some(x => !f.school || x.school.id === +f.school)) && (f.show !== 'over' || p.sum.over > 0) && (!f.school || p.rows.some(x => x.school.id === +f.school))));
        $('#people tbody').innerHTML = html`${rows.map(p => {
          const left = [...new Set(p.wait.map(x => x.school))];
          return html`<tr><td><a class="link" href="#/karta/${ym}/${p.id}"><strong>${p.name}</strong></a><small>${p.login}</small></td><td>${[...new Set(p.rows.map(x => x.school.name))].join(', ')}</td><td class="r">${num(p.sum.p)}</td><td class="r">${num(p.sum.d)}</td><td class="r">${num(p.sum.total)}</td>
            ${r.full && html`<td class="r">${p.sum.norm === null ? html`<span class="soft">brak</span>` : num(p.sum.norm)}</td><td class="r ${p.sum.over ? 'bad' : ''}">${p.sum.over ? num(p.sum.over) : ''}</td>`}
            <td>${!p.rows.length ? '' : left.length ? html`<span class="tag red">Czeka: ${left.map(s => s.name).join(', ')}</span>` : html`<span class="tag ink">Zaakceptowana</span>`}</td></tr>`;
        })}`;
        $('#none').textContent = rows.length ? '' : busy.length || f.show === 'none' ? 'Nikt nie pasuje do tych filtrów.' : 'W tym miesiącu nikt jeszcze nie wpisał godzin.';
      };
      form.addEventListener('input', draw); form.addEventListener('submit', e => e.preventDefault()); draw();
    };
  },

  async uzytkownicy() {
    let schools;
    [users, schools] = await Promise.all([api('GET', '/admin/users'), api('GET', '/admin/schools')]);
    return () => {
      state = { schools };
      const role = u => [u.role === 'admin' ? 'Administrator' : 'Pracownik', u.approves && html`<small>akceptuje: ${u.approves.split(',').length === schools.length ? 'wszystkie szkoły' : schools.filter(s => u.approves.split(',').includes(String(s.id))).map(s => s.name).join(', ')}</small>`];
      const active = users.filter(u => !u.blocked_at).length;
      shell('uzytkownicy', 'Użytkownicy', html`
        <div class="head"><div><h1>Użytkownicy</h1><p class="soft">${plural(active, 'aktywne konto', 'aktywne konta', 'aktywnych kont')}, ${plural(users.length - active, 'zablokowane', 'zablokowane', 'zablokowanych')}</p></div><div class="actions"><button class="btn" data-do="import">Wczytaj z Excela</button><button class="btn main" data-do="user">Dodaj użytkownika</button></div></div>
        <section class="sheet"><label class="noprint">Szukaj<input type="search" id="find" placeholder="Nazwisko, nazwa użytkownika lub e-mail"></label>
        <div class="wrap"><table id="users"><thead><tr><th>Osoba</th><th>Nazwa użytkownika</th><th class="r">Norma</th><th>Uprawnienia</th><th>Ostatnie logowanie</th><th>Konto</th><th></th></tr></thead><tbody>
        ${users.map(u => html`<tr class="${u.blocked_at ? 'blocked' : ''}"><td><strong>${u.name}</strong><small>${u.email}</small></td><td>${u.login}</td><td class="r">${u.pensum ? num(u.pensum) : ''}</td><td>${role(u)}</td>
          <td class="num">${when(u.last_login)}</td>
          <td>${u.blocked_at ? html`<span class="tag red">Zablokowane</span><small>${u.blocked_reason}</small>` : u.must_change ? html`<span class="tag">Hasło tymczasowe</span>` : u.sessions ? html`<span class="tag ink">Online</span>` : html`<span class="tag">Aktywne</span>`}</td>
          <td><div class="actions"><button class="btn small" data-do="user" data-id="${u.id}" aria-label="Edytuj: ${u.name}">Edytuj</button>${u.id !== me.id && (u.blocked_at ? html`<button class="btn small" data-do="unblock" data-id="${u.id}" aria-label="Odblokuj: ${u.name}">Odblokuj</button>` : html`<button class="btn small danger" data-do="block" data-id="${u.id}" aria-label="Zablokuj: ${u.name}">Zablokuj</button>`)}</div></td></tr>`)}
        </tbody></table></div><p class="empty" id="none" hidden>Nikt nie pasuje do wyszukiwania.</p></section>`);
      $('#find').addEventListener('input', e => {
        const q = e.target.value.trim().toLowerCase();
        let shown = 0;
        document.querySelectorAll('#users tbody tr').forEach((tr, i) => { const u = users[i]; tr.hidden = !`${u.name} ${u.login} ${u.email}`.toLowerCase().includes(q); shown += !tr.hidden; });
        $('#none').hidden = shown > 0;
      });
    };
  },

  async logowania(q = '') {
    const f = new URLSearchParams(q);
    const [d, list] = await Promise.all([api('GET', `/admin/logins?${f}`), api('GET', '/admin/users')]);
    users = list;
    return () => {
      const opt = (v, t, k) => html`<option value="${v}" ${f.get(k) === String(v) && html`selected`}>${t}</option>`;
      const page = n => { const x = new URLSearchParams(f); x.set('page', n); return `#/logowania/${x}`; };
      shell('logowania', 'Logowania', html`
        <div class="head"><div><h1>Logowania</h1><p class="soft">Historia jest usuwana po ${d.keep_days} dniach.</p></div><button class="btn" data-do="logins-excel" data-q="${f}">Pobierz do Excela</button></div>
        <section class="sheet"><h2>Zalogowani teraz</h2><div class="wrap"><table><thead><tr><th>Osoba</th><th>Ostatnia aktywność</th><th>Urządzenie</th><th>Adres IP</th><th></th></tr></thead><tbody>
          ${d.sessions.map(s => html`<tr><td><strong>${s.name}</strong></td><td class="num">${when(s.seen_at)}</td><td>${device(s.ua)}</td><td class="num">${s.ip}</td><td>${s.user_id === me.id ? html`<span class="soft">To Ty</span>` : html`<button class="btn small" data-do="kick" data-id="${s.user_id}" aria-label="Wyloguj: ${s.name}">Wyloguj</button>`}</td></tr>`)}</tbody></table></div></section>
        <section class="sheet"><h2>Historia</h2><form class="filters">
          <label>Osoba<select name="user"><option value="">Wszyscy</option>${users.map(u => opt(u.id, u.name, 'user'))}</select></label>
          <label>Wynik<select name="result"><option value="">Wszystkie</option>${opt('failed', 'Tylko nieudane', 'result')}${Object.entries(RESULTS).map(([k, t]) => opt(k, t, 'result'))}</select></label>
          <label>Od dnia<input type="date" name="from" value="${f.get('from') || ''}"></label><label>Do dnia<input type="date" name="to" value="${f.get('to') || ''}"></label>
          <button class="btn" type="submit">Filtruj</button></form>
          <div class="wrap"><table><thead><tr><th>Czas</th><th>Osoba</th><th>Wynik</th><th>Urządzenie</th><th>Adres IP</th></tr></thead><tbody>
          ${d.rows.map(r => html`<tr><td class="num">${when(r.at)}</td><td><strong>${r.name || 'Nieznana osoba'}</strong><small>${r.login}</small></td><td><span class="tag ${r.result === 'ok' ? 'ink' : 'red'}">${RESULTS[r.result]}</span></td><td>${device(r.ua)}</td><td class="num">${r.ip}</td></tr>`)}</tbody></table></div>
          ${!d.rows.length && html`<p class="empty">Brak logowań dla tych filtrów. Zmień osobę, wynik lub daty.</p>`}
          <div class="pager">${d.page > 0 && html`<a class="btn small" href="${page(d.page - 1)}">Nowsze</a>`}<span class="soft">Razem: ${d.total}</span>${(d.page + 1) * 50 < d.total && html`<a class="btn small" href="${page(d.page + 1)}">Starsze</a>`}</div></section>`);
      $('.filters').addEventListener('submit', e => {
        e.preventDefault();
        const x = new URLSearchParams([...new FormData(e.target)].filter(([, v]) => v));
        go(`#/logowania/${x}`);
      });
    };
  },

  async ustawienia(page = '0') {
    const [schools, closures, log] = await Promise.all([api('GET', '/admin/schools'), api('GET', '/admin/closures'), api('GET', `/admin/audit?page=${+page || 0}`)]);
    return () => {
      state = { schools, closures };
      shell('ustawienia', 'Ustawienia', html`<h1>Ustawienia</h1><div class="two">
        <section class="sheet"><h2>Szkoły</h2><table><thead><tr><th>Szkoła</th><th>Godziny akceptuje</th><th></th></tr></thead><tbody>${schools.map(s => html`<tr><td>${s.active ? html`<strong>${s.name}</strong>` : html`<span class="soft">${s.name} (ukryta)</span>`}</td><td>${s.approvers || html`<span class="soft">nikt</span>`}${s.waiting && html`<small>po założeniu konta także: ${s.waiting}</small>`}</td><td><button class="btn small" data-do="school" data-id="${s.id}" aria-label="Zmień: ${s.name}">Zmień</button></td></tr>`)}</tbody></table>
          <p class="hint">Osoby akceptujące wybierasz w Użytkownikach, przyciskiem Edytuj.</p>
          <form class="form" id="new-school">${errorBox}<label>Nowa szkoła<input name="name" maxlength="60" required></label><div><button class="btn" type="submit">Dodaj szkołę</button></div></form></section>
        <section class="sheet"><h2>Dni wolne</h2><p class="soft">W te dni nie można wpisać godzin. Święta ustawowe są blokowane same.</p><table><tbody>${closures.map(c => html`<tr><td><strong>${c.name}</strong><small>${niceDate(c.date_from)}${c.date_to !== c.date_from ? ` do ${niceDate(c.date_to)}` : ''}</small></td><td><button class="btn small" data-do="closure-delete" data-id="${c.id}" aria-label="Usuń: ${c.name}">Usuń</button></td></tr>`)}</tbody></table>
          <form class="form" id="new-closure">${errorBox}<label>Powód<input name="name" maxlength="100" placeholder="Na przykład dzień dyrektorski" required></label><div class="pair"><label>Od<input type="date" name="date_from" required></label><label>Do<input type="date" name="date_to"><span class="hint">Puste oznacza jeden dzień.</span></label></div><div><button class="btn" type="submit">Dodaj dni wolne</button></div></form></section></div>
        <section class="sheet"><h2>Nazwa na stronie</h2><form class="form" id="company">${errorBox}<label>Nazwa szkoły lub zespołu<input name="company" value="${me.company}" maxlength="100" required><span class="hint">Widoczna na stronie logowania i w nagłówku.</span></label><div><button class="btn" type="submit">Zapisz nazwę</button></div></form></section>
        <section class="sheet"><h2>Dziennik zmian</h2><div class="wrap"><table><thead><tr><th>Czas</th><th>Kto</th><th>Co</th><th>Kogo dotyczy</th><th>Szczegóły</th></tr></thead><tbody>
          ${log.rows.map(r => html`<tr><td class="num">${when(r.at)}</td><td>${r.actor}</td><td><strong>${r.action}</strong></td><td>${r.target}</td><td>${r.detail}</td></tr>`)}</tbody></table></div>
          <div class="pager">${log.page > 0 && html`<a class="btn small" href="#/ustawienia/${log.page - 1}">Nowsze</a>`}<span class="soft">Razem: ${log.total}</span>${(log.page + 1) * 50 < log.total && html`<a class="btn small" href="#/ustawienia/${log.page + 1}">Starsze</a>`}</div></section>`);
      onSubmit($('#new-school'), async d => { await api('POST', '/admin/schools', d); toast('Dodano szkołę'); await refresh(); });
      onSubmit($('#new-closure'), async d => { await api('POST', '/admin/closures', d); toast('Dodano dni wolne'); await refresh(); });
      onSubmit($('#company'), async d => { await api('PUT', '/admin/company', d); me = await api('GET', '/me'); toast('Zapisano nazwę'); await refresh(); });
    };
  },
};

// ---------- okna ----------
function userDialog(id) {
  const u = users.find(x => x.id === +id), has = (u?.approves || '').split(',');
  // Konto założone przed wczytaniem listy ma tylko pełne imię i nazwisko.
  const first = u?.first_name ?? u?.name.split(' ').slice(0, -1).join(' ') ?? '', last = u?.last_name ?? u?.name.split(' ').at(-1) ?? '';
  openDialog(u ? u.name : 'Nowy użytkownik', html`<form class="form" autocomplete="off">${errorBox}
    <div class="pair"><label>Imię<input name="first_name" value="${first}" maxlength="60" required></label><label>Nazwisko<input name="last_name" value="${last}" maxlength="60" required></label></div>
    <div class="pair"><label>Nazwa użytkownika<input name="login" value="${u?.login || ''}" autocapitalize="none" spellcheck="false" required></label><label>Norma tygodniowa (h)<input name="pensum" inputmode="decimal" value="${u?.pensum ? num(u.pensum) : ''}"><span class="hint">Pensum. Puste: nie liczymy godzin ponad normę.</span></label></div>
    <label>Adres e-mail<input type="email" name="email" value="${u?.email || ''}" maxlength="120"></label>
    <label>Uprawnienia<select name="role" ${u?.id === me.id && html`disabled`}><option value="pracownik">Pracownik: własna karta</option><option value="admin" ${u?.role === 'admin' && html`selected`}>Administrator: cały panel</option></select></label>
    <fieldset class="schools"><legend>Akceptuje godziny w szkołach</legend>${state.schools.map(s => html`<label class="chip"><input type="checkbox" value="${s.id}" ${has.includes(String(s.id)) && html`checked`}>${s.name}</label>`)}</fieldset>
    <div class="actions"><button class="btn main" type="submit">${u ? 'Zapisz zmiany' : 'Dodaj użytkownika'}</button>${closeBtn()}${u && u.id !== me.id && html`<button type="button" class="btn" data-do="reset" data-id="${u.id}">Nadaj nowe hasło</button>`}</div></form>`);
  const form = $('form', dialog);
  onSubmit(form, async d => {
    const pensum = d.pensum.trim() ? toNum(d.pensum) : null;
    if (Number.isNaN(pensum)) throw new Error('Norma tygodniowa musi być liczbą, na przykład 18.');
    const body = { role: me.role, ...d, pensum, approves: [...form.querySelectorAll('.chip input:checked')].map(x => +x.value) };
    const password = u ? '' : tempPassword();
    if (!u) Object.assign(body, await newCredentials(password));
    const r = await api(u ? 'PUT' : 'POST', `/admin/users${u ? `/${u.id}` : ''}`, body);
    if (u?.id === me.id) me = await api('GET', '/me');
    if (u) { dialog.close(); toast('Zapisano zmiany'); } else secretDialog('Dodano użytkownika', { ...r, password });
    await refresh();
  });
}

// ---------- wczytywanie z Excela ----------
const FIELDS = [['login', 'Nazwa użytkownika', /u[żz]ytkownik|login|user/i], ['first_name', 'Imię', /imi[ęe]/i], ['last_name', 'Nazwisko', /nazwisko/i], ['email', 'Adres e-mail', /mail/i], ['pensum', 'Norma tygodniowa (pensum)', /pensum|norma/i]];
function importDialog() {
  openDialog('Wczytaj użytkowników z Excela', html`<form class="form">${errorBox}<p>Potrzebne kolumny: nazwa użytkownika, imię i nazwisko. E-mail i pensum są opcjonalne. Pozostałych kolumn strona nie wysyła na serwer.</p>
    <label>Plik .xlsx lub .csv<input type="file" name="file" accept=".xlsx,.csv" required></label><div id="map" class="form"></div><div class="actions"><button class="btn main" type="submit" id="run" disabled>Wczytaj</button>${closeBtn()}</div></form>`);
  const form = $('form', dialog), run = $('#run'), err = $('.error', form);
  let people = [];
  form.elements.file.addEventListener('change', async e => {
    err.textContent = ''; run.disabled = true; $('#map').innerHTML = '';
    try {
      const file = e.target.files[0];
      if (!file) return;
      if (file.size > 10e6) throw new Error('Plik jest za duży. Zostaw w nim tylko listę pracowników.');
      const rows = await readTable(file), score = r => FIELDS.filter(f => r.some(c => f[2].test(c))).length;
      const at = rows.slice(0, 20).reduce((best, r, i) => score(r) > score(rows[best]) ? i : best, 0), head = rows[at] || [];
      if (rows.length <= at + 1) throw new Error('W pliku nie ma listy pracowników.');
      const guess = f => { const exact = head.findIndex(c => f[2].test(c) && !(f[0] === 'login' && /mail/i.test(c)) && !(f[0] === 'first_name' && /nazwisk/i.test(c)) && !(f[0] === 'last_name' && /imi/i.test(c))); return exact >= 0 ? exact : head.findIndex(c => f[2].test(c)); };
      $('#map').innerHTML = html`<p class="label">Sprawdź, czy kolumny się zgadzają</p><div class="pair">${FIELDS.map(f => { const g = guess(f); return html`<label>${f[1]}<select data-map="${f[0]}"><option value="-1">Brak w pliku</option>${head.map((h, i) => html`<option value="${i}" ${i === g && html`selected`}>${h.trim() || `Kolumna ${i + 1}`}</option>`)}</select></label>`; })}</div><p class="hint">Gdy imię i nazwisko są w jednej kolumnie, wybierz ją w obu polach.</p><div id="preview"></div>`;
      const build = () => {
        const col = Object.fromEntries([...form.querySelectorAll('[data-map]')].map(s => [s.dataset.map, +s.value])), notes = [], seen = new Set();
        people = [];
        rows.slice(at + 1).forEach((r, i) => {
          const get = k => col[k] < 0 ? '' : String(r[col[k]] ?? '').trim().replace(/\s+/g, ' '), line = at + i + 2;
          const u = { login: get('login').toLowerCase(), first_name: get('first_name'), last_name: get('last_name'), email: get('email'), pensum: null };
          if (col.first_name >= 0 && col.first_name === col.last_name) {
            const w = u.first_name.split(' '), lastFirst = /nazwisk.*imi/i.test(head[col.first_name]);
            [u.first_name, u.last_name] = lastFirst ? [w.slice(1).join(' '), w[0]] : [w.slice(0, -1).join(' '), w.at(-1)];
          }
          if (!u.login && !u.last_name) return;
          if (!/^[\p{L}\d._@+-]{3,40}$/u.test(u.login) || !u.first_name || !u.last_name) return notes.push(`pominięto ${u.login || u.last_name}: brakuje nazwy użytkownika, imienia lub nazwiska`);
          if (seen.has(u.login)) return notes.push(`pominięto powtórzenie: ${u.login}`);
          seen.add(u.login);
          const n = toNum(get('pensum'));
          if (n > 0 && n <= 60) u.pensum = n; else if (get('pensum') && n !== 0) notes.push(`${u.login}: norma „${get('pensum')}” nie jest liczbą godzin, zostanie pusta`);
          people.push(u);
        });
        const known = new Set(users.map(u => u.login.toLowerCase())), old = people.filter(p => known.has(p.login)).length;
        $('#preview').innerHTML = html`<p><strong>Nowe konta: ${people.length - old}. Aktualizacja danych: ${old}.</strong></p>${people.slice(0, 3).map(p => html`<p class="soft">${p.login}: ${p.first_name} ${p.last_name}${p.email && `, ${p.email}`}${p.pensum && `, norma ${num(p.pensum)}`}</p>`)}${notes.length > 0 && html`<details><summary>Uwagi: ${notes.length}</summary><ul>${notes.slice(0, 100).map(n => html`<li>${n}</li>`)}</ul></details>`}`;
        run.disabled = !people.length; run.textContent = `Wczytaj (${people.length})`;
      };
      form.querySelectorAll('[data-map]').forEach(s => s.addEventListener('change', build)); build();
    } catch (x) { err.textContent = x.message; }
  });
  onSubmit(form, async () => {
    const known = new Set(users.map(u => u.login.toLowerCase())), made = [], list = people;
    let done = 0, updated = 0, problem = '';
    form.elements.file.disabled = true;
    form.querySelectorAll('select').forEach(s => { s.disabled = true; });
    try {
      for (let i = 0; i < list.length; i += 20) {
        run.textContent = `Wczytuję ${done} z ${list.length}…`;
        const part = await Promise.all(list.slice(i, i + 20).map(async p => { if (known.has(p.login)) return [p, '']; const password = tempPassword(); return [{ ...p, ...await newCredentials(password) }, password]; }));
        const r = await api('POST', '/admin/import', { users: part.map(x => x[0]) }), created = new Set(r.created);
        for (const [p, password] of part) if (created.has(p.login)) made.push([p.last_name, p.first_name, p.login, password, p.email]);
        updated += r.updated; done += part.length;
      }
    } catch (x) { problem = x.message; }
    // Hasła zna tylko ta przeglądarka, więc lista musi trafić do pliku także po przerwaniu.
    const save = () => download('hasla-tymczasowe.xlsx', [{ name: 'Hasła tymczasowe', head: ['Nazwisko', 'Imię', 'Nazwa użytkownika', 'Hasło tymczasowe', 'E-mail'], rows: made }]);
    if (made.length) save();
    openDialog(problem ? 'Wczytano część osób' : 'Wczytano użytkowników', html`<div class="form">${problem && html`<p class="error">${problem} Wczytano ${done} z ${list.length}. Wczytaj ten sam plik ponownie, a strona dokończy resztę.</p>`}<p>Nowe konta: <strong>${made.length}</strong>, zaktualizowane: <strong>${updated}</strong>.</p>
      ${made.length > 0 && html`<p>Plik <strong>hasla-tymczasowe.xlsx</strong> został pobrany. Zachowaj go, bo po zamknięciu okna tych haseł nie da się odczytać. Każdemu przekaż tylko jego hasło, a po rozdaniu usuń plik.</p>`}
      <div class="actions">${made.length > 0 && html`<button class="btn" id="again">Pobierz plik ponownie</button>`}<button class="btn main" data-do="close">Gotowe</button></div></div>`);
    $('#again')?.addEventListener('click', save);
    await refresh();
  });
}
const secretDialog = (title, r) => openDialog(title, html`<div class="form"><p>Nazwa użytkownika: <strong>${r.login}</strong></p><div><p class="label">Hasło tymczasowe</p><p class="secret">${r.password}</p></div><p>Przekaż je tej osobie. Po zamknięciu okna nie będzie można go odczytać. Przy pierwszym logowaniu system poprosi o ustawienie własnego hasła.</p><div class="actions"><button class="btn main" data-do="close">Gotowe</button></div></div>`);

// Potwierdzenie z opcjonalnym polem tekstowym.
function confirmDialog(title, info, action, run, { field, danger } = {}) {
  openDialog(title, html`<form class="form">${errorBox}<p>${info}</p>${field && html`<label>${field}<textarea name="text" maxlength="200" required></textarea></label>`}<div class="actions"><button class="btn main ${danger ? 'danger' : ''}" type="submit">${action}</button>${closeBtn()}</div></form>`);
  onSubmit($('form', dialog), async d => { const keep = await run(d.text); if (!keep) dialog.close(); await refresh(); });
}

// ---------- akcje ----------
const go = to => { if (location.hash === to) route(); else location.hash = to; };
const byId = id => users.find(u => u.id === +id);
const ACTIONS = {
  close: () => dialog.close(),
  reload: () => route(),
  print: () => print(),
  go: d => go(d.to),
  import: () => importDialog(),
  user: d => userDialog(d.id),
  async logout() { if (dirty.size && !confirm(LEAVE)) return; dirty.clear(); await api('POST', '/logout'); me = null; history.replaceState(null, '', '/'); gate(); },
  password() {
    openDialog('Zmień hasło', html`<form class="form">${errorBox}${passwordFields}<p class="hint">Inne urządzenia zostaną wylogowane.</p><div class="actions"><button class="btn main" type="submit">Zmień hasło</button>${closeBtn()}</div></form>`);
    onSubmit($('form', dialog), async d => { await savePassword(d); dialog.close(); toast('Zmieniono hasło'); });
  },
  async 'save-card'() {
    const { m, cells, saved, chosen } = state, btn = $('#save');
    btn.disabled = true;
    try {
      await api('PUT', `/card/${m.month}`, { user: m.user.id, cells: [...dirty].map(k => { const c = cells.get(k), was = saved.get(k); return { date: k.slice(0, 10), department_id: +k.slice(11), p: c.p, d: c.d, was: [was?.p || 0, was?.d || 0] }; }) });
      dirty.clear(); toast('Zapisano kartę');
      const y = scrollY, x = $('.grid-wrap')?.scrollLeft || 0;
      await route();
      for (const id of chosen) state.chosen.add(id);
      document.querySelectorAll('[data-school]').forEach(b => { b.checked = state.chosen.has(+b.dataset.school); });
      drawTable(); scrollTo(0, y); if ($('.grid-wrap')) $('.grid-wrap').scrollLeft = x;
    } catch (e) { if (btn.isConnected) recount(); throw e; }
  },
  async 'approve-all'() {
    await approve(cardRows().filter(r => !r.approved_at && state.m.approve.includes(r.school)).map(r => key(r.date, r.school)), true);
    toast('Zaakceptowano godziny');
  },
  excel: () => download(`raport-godzin-${state.month}.xlsx`, reportSheets(state.report)),
  async 'logins-excel'(d) {
    const { rows } = await api('GET', `/admin/logins?${d.q}&all=1`);
    download('logowania.xlsx', [{ name: 'Logowania', head: ['Czas', 'Osoba', 'Nazwa użytkownika', 'Wynik', 'Urządzenie', 'Adres IP'], rows: rows.map(r => [when(r.at), r.name || '', r.login, RESULTS[r.result], device(r.ua), r.ip]) }]);
  },
  school(d) {
    const s = state.schools.find(x => x.id === +d.id);
    openDialog(s.name, html`<form class="form">${errorBox}<label>Nazwa<input name="name" value="${s.name}" maxlength="60" required></label><label class="check"><input type="checkbox" name="active" ${s.active && html`checked`}>Widoczna przy wpisywaniu godzin</label><p class="hint">Ukrycie szkoły nie usuwa wpisanych wcześniej godzin.</p><div class="actions"><button class="btn main" type="submit">Zapisz</button>${closeBtn()}</div></form>`);
    onSubmit($('form', dialog), async f => { await api('PUT', `/admin/schools/${s.id}`, { name: f.name, active: !!f.active }); dialog.close(); toast('Zapisano szkołę'); await refresh(); });
  },
  'closure-delete'(d) {
    const c = state.closures.find(x => x.id === +d.id);
    confirmDialog(`Usunąć: ${c.name}?`, 'W te dni znów będzie można wpisywać godziny.', 'Usuń dni wolne', async () => { await api('DELETE', `/admin/closures/${c.id}`); toast('Usunięto dni wolne'); });
  },
  block(d) {
    const u = byId(d.id);
    confirmDialog(`Zablokować konto: ${u.name}?`, 'Ta osoba zostanie od razu wylogowana ze wszystkich urządzeń i nie zaloguje się ponownie. Jej karty godzin zostaną zachowane.', 'Zablokuj konto', async t => { await api('POST', `/admin/users/${u.id}/block`, { reason: t }); toast('Zablokowano konto'); }, { field: 'Powód blokady (widzą go tylko administratorzy)', danger: true });
  },
  unblock(d) {
    const u = byId(d.id);
    confirmDialog(`Odblokować konto: ${u.name}?`, 'Ta osoba znów zaloguje się swoim dotychczasowym hasłem.', 'Odblokuj konto', async () => { await api('POST', `/admin/users/${u.id}/unblock`); toast('Odblokowano konto'); });
  },
  kick(d) {
    const u = byId(d.id);
    confirmDialog(`Wylogować: ${u.name}?`, 'Zakończymy sesje na wszystkich urządzeniach. Ta osoba będzie mogła zalogować się ponownie.', 'Wyloguj', async () => { await api('POST', `/admin/users/${u.id}/logout`); toast('Wylogowano'); });
  },
  reset(d) {
    const u = byId(d.id);
    confirmDialog(`Nadać nowe hasło: ${u.name}?`, 'Obecne hasło przestanie działać, a ta osoba zostanie wylogowana.', 'Nadaj nowe hasło', async () => { const password = tempPassword(), r = await api('POST', `/admin/users/${u.id}/reset`, await newCredentials(password)); secretDialog('Nadano nowe hasło', { ...r, password }); return true; });
  },
};
document.addEventListener('click', async e => {
  const b = e.target.closest('[data-do]');
  if (!b) return;
  try { await ACTIONS[b.dataset.do](b.dataset); } catch (x) { toast(x.message); }
});
document.addEventListener('input', e => { if (e.target.matches('.hour')) editHour(e.target); });
document.addEventListener('change', async e => {
  const x = e.target;
  if (x.dataset.school) {
    const id = +x.dataset.school;
    // Odznaczenie tylko chowa kolumny, więc nie może ukryć wpisanych godzin.
    if (!x.checked && cardRows().some(r => r.school === id)) { x.checked = true; toast('W tej szkole są wpisane godziny. Najpierw je usuń.'); return; }
    if (x.checked) state.chosen.add(id); else state.chosen.delete(id);
    drawTable();
  } else if (x.dataset.approve) {
    x.disabled = true;
    try { await approve([x.dataset.approve], x.checked); } catch (err) { toast(err.message); recount(); }
  }
});
// Enter i strzałki przechodzą między dniami, jak w arkuszu.
document.addEventListener('keydown', e => {
  if (!e.target.matches?.('.hour') || !['Enter', 'ArrowDown', 'ArrowUp'].includes(e.key)) return;
  e.preventDefault();
  const list = [...document.querySelectorAll(`.hour[data-type="${e.target.dataset.type}"][data-cell$="${e.target.dataset.cell.slice(10)}"]`)], next = list[list.indexOf(e.target) + (e.key === 'ArrowUp' ? -1 : 1)];
  next?.focus(); next?.select();
});
const LEAVE = 'Masz niezapisane godziny. Wyjść bez zapisywania?';
addEventListener('beforeunload', e => { if (dirty.size) e.preventDefault(); });
addEventListener('hashchange', () => {
  if (dirty.size && !confirm(LEAVE)) { history.replaceState(null, '', lastHash || '#/karta'); return; }
  dirty.clear(); dialog.close();
  if (me) { route(); scrollTo(0, 0); }
});

try { me = await api('GET', '/me'); enter(); } catch { gate(); }
