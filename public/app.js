import { deriveKey, newCredentials, checkPassword, tempPassword } from './password.js';

// ---------- narzędzia ----------
class Html { constructor(s) { this.s = s; } toString() { return this.s; } }
const esc = v => String(v).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const out = v => v instanceof Html ? v.s : Array.isArray(v) ? v.map(out).join('') : v === null || v === undefined || v === false ? '' : esc(v);
// Każda wstawiona wartość jest zabezpieczana, chyba że sama powstała z html``.
const html = (parts, ...vals) => new Html(parts.reduce((s, p, i) => s + out(vals[i - 1]) + p));

const $ = (s, r = document) => r.querySelector(s);
const app = $('#app'), dialog = $('#dialog');
let me = null, users = [], state = {}, tick = 0;

const pad = n => String(n).padStart(2, '0');
const hm = m => `${m < 0 ? '−' : ''}${Math.floor(Math.abs(m) / 60)}:${pad(Math.abs(m) % 60)}`;
const signed = m => m > 0 ? `+${hm(m)}` : hm(m);
const isoToday = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const MONTHS = ['styczeń', 'luty', 'marzec', 'kwiecień', 'maj', 'czerwiec', 'lipiec', 'sierpień', 'wrzesień', 'październik', 'listopad', 'grudzień'];
const DAYS = ['niedziela', 'poniedziałek', 'wtorek', 'środa', 'czwartek', 'piątek', 'sobota'];
const SHORT = ['nd.', 'pn.', 'wt.', 'śr.', 'czw.', 'pt.', 'sob.'];
const monthName = ym => { const s = MONTHS[+ym.slice(5) - 1]; return `${s[0].toUpperCase()}${s.slice(1)} ${ym.slice(0, 4)}`; };
const shiftMonth = (ym, n) => { const d = new Date(+ym.slice(0, 4), +ym.slice(5) - 1 + n, 1); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`; };
const niceDate = d => new Date(`${d}T12:00`).toLocaleDateString('pl-PL', { day: 'numeric', month: 'long', year: 'numeric' });
const when = ts => ts ? new Date(ts).toLocaleString('pl-PL', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : 'nigdy';
const plural = (n, a, b, c) => `${n} ${n === 1 ? a : [2, 3, 4].includes(n % 10) && ![12, 13, 14].includes(n % 100) ? b : c}`;
const KINDS = { praca: 'Praca', urlop: 'Urlop', chorobowe: 'Zwolnienie lekarskie', inna: 'Inna nieobecność' };
const STATUS = { open: ['W trakcie', ''], submitted: ['Do zatwierdzenia', 'ink'], approved: ['Zatwierdzona', 'ink'], returned: ['Do poprawy', 'red'] };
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
  if (r.status === 401 && me && !['/password', '/login'].includes(path)) { me = null; dialog.close(); gate(data.error); }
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
      <label>Login<input name="login" autocomplete="username" autocapitalize="none" spellcheck="false" required></label>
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
      <label>Nazwa firmy<input name="company" maxlength="100" required></label>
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
  <label>Nowe hasło<input name="next" type="password" autocomplete="new-password" minlength="10" required><span class="hint">Co najmniej 10 znaków, bez loginu w środku.</span></label>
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
const NAV = [['karta', 'Moja karta'], ['zespol', 'Zespół'], ['uzytkownicy', 'Użytkownicy'], ['logowania', 'Logowania'], ['ustawienia', 'Ustawienia']];
function shell(page, title, content) {
  document.title = `${title}, Karta godzin`;
  app.innerHTML = html`<header class="top"><div class="top-in"><div class="brand">${me.company}</div>
    ${me.role === 'admin' && html`<nav aria-label="Główna">${NAV.map(([k, t]) => html`<a href="#/${k}" ${k === page ? html`aria-current="page"` : ''}>${t}</a>`)}</nav>`}
    <div class="me"><span>${me.name}</span><button class="link" data-do="password">Zmień hasło</button><button class="link" data-do="logout">Wyloguj się</button></div>
    </div></header><main>${content}</main>`;
  const nav = $('.top nav'), tab = $('[aria-current]');
  if (tab) nav.scrollLeft = tab.offsetLeft - nav.offsetLeft - 40;
}

let turn = 0;
async function route() {
  if (!me) return gate();
  if (me.must_change) return firstPassword();
  const [, page = 'karta', a, b] = location.hash.split('/');
  const admin = me.role === 'admin', mine = ++turn;
  clearInterval(tick);
  const view = !admin || page === 'karta' || !Object.hasOwn(VIEWS, page) ? VIEWS.karta : VIEWS[page];
  try {
    const draw = await (view === VIEWS.karta ? view(page === 'karta' ? a : '', page === 'karta' ? b : '') : view(a, b));
    if (mine === turn && me) draw();
  } catch (e) {
    if (mine === turn && me) shell(page, 'Błąd', html`<div class="sheet"><h2>Nie udało się wczytać strony</h2><p>${e.message}</p><p><button class="btn" data-do="reload">Spróbuj ponownie</button></p></div>`);
  }
}
async function refresh() { const y = scrollY; await route(); scrollTo(0, y); }

// ---------- karta miesiąca ----------
const toMin = t => +t.slice(0, 2) * 60 + +t.slice(3);
function dayBar(day, spill, today, dailyNorm) {
  // Szerokość 1440 = minuty doby. Czerwona część to godziny ponad normę dnia.
  const parts = spill.map(({ end, over }) => {
    const all = toMin(end), red = Math.min(all, over);
    return html`<rect class="spill" x="0" y="8" width="${all - red}" height="14"/>${red > 0 && html`<rect class="over" x="${all - red}" y="8" width="${red}" height="14"/>`}`;
  });
  let left = Math.max(0, day.worked - day.over);
  for (const e of day.entries) {
    if (e.kind !== 'praca') continue;
    const x = toMin(e.start);
    if (!e.end) {
      const now = new Date(), w = day.date === today ? Math.max(6, now.getHours() * 60 + now.getMinutes() - x) : 12;
      parts.push(html`<rect class="live" x="${x}" y="6" width="${w}" height="18"/>`);
      continue;
    }
    const len = e.end < e.start ? 1440 - x + toMin(e.end) : toMin(e.end) - x;
    const normal = left >= e.minutes ? len : Math.min(len, left ? left + e.break_min : 0);
    left = Math.max(0, left - e.minutes);
    const a = Math.min(x + normal, 1440), z = Math.min(x + len, 1440);
    if (a > x) parts.push(html`<rect class="ok" x="${x}" y="6" width="${a - x}" height="18"/>`);
    if (z > a) parts.push(html`<rect class="over" x="${a}" y="6" width="${z - a}" height="18"/>`);
  }
  return html`<svg class="bar ${parts.length ? '' : 'none'}" viewBox="0 0 1440 30" preserveAspectRatio="none" aria-hidden="true">${[0, 360, 720, 1080, 1440].map(x => html`<path class="grid" d="M${x} 0V30"/>`)}${parts}</svg>`;
}

function monthCard(m, { admin, editable, heading }) {
  const s = m.summary, link = ym => `#/karta/${ym}${admin ? `/${m.user.id}` : ''}`;
  let spill = m.spill.map(end => ({ end, over: 0 }));
  const rows = m.days.map(d => {
    const bar = dayBar(d, spill, m.today, m.user.daily_norm);
    spill = d.entries.filter(e => e.end && e.end < e.start).map(e => ({ end: e.end, over: Math.min(d.over, e.minutes) }));
    const notes = d.entries.map(e => e.note).filter(Boolean);
    const n = +d.date.slice(8);
    const canAdd = editable && d.date >= m.user.start_date && (d.date <= m.today || d.workday);
    return html`<li class="day ${d.workday ? '' : 'off'} ${d.date === m.today ? 'today' : ''}">
      <span class="n">${n}</span><span class="soft"><span class="long">${DAYS[d.weekday]}</span><span class="short">${SHORT[d.weekday]}</span></span>
      ${bar}
      <div class="times">${d.entries.map(e => {
        const label = e.kind === 'praca' ? `${e.start}–${e.end || 'trwa'}${e.break_min ? `, przerwa ${e.break_min} min` : ''}` : `${KINDS[e.kind]}${e.minutes < m.user.daily_norm ? ` ${hm(e.minutes)}` : ''}`;
        return html`<div class="line">${editable ? html`<button class="link" data-do="entry" data-id="${e.id}" data-date="${d.date}">${label}</button>` : html`<span>${label}</span>`}${e.project && html`<span class="soft">${e.project}</span>`}</div>`;
      })}${!d.entries.length && (d.holiday ? html`<span class="soft">${d.holiday}</span>` : d.missing ? html`<span class="bad">Brak wpisu</span>` : '')}</div>
      <span class="total">${d.worked ? hm(d.worked) : ''}</span>
      <span class="add-cell">${canAdd && html`<button class="add" data-do="entry" data-date="${d.date}" aria-label="Dodaj wpis, ${niceDate(d.date)}">+</button>`}</span>
      ${d.warnings.length > 0 && html`<span class="remarks">${d.warnings.join('. ')}</span>`}
      ${notes.length > 0 && html`<span class="remarks note">${notes.join('; ')}</span>`}</li>`;
  });
  const stamp = { submitted: 'Wysłana', approved: 'Zatwierdzona', returned: 'Do poprawy' }[m.status];
  const H = html([`<${heading}>`]), HE = html([`</${heading}>`]);
  return html`<section class="sheet card"><div class="card-head"><div>
      <div class="month"><button class="arrow" data-do="go" data-to="${link(shiftMonth(m.month, -1))}" aria-label="Poprzedni miesiąc">‹</button>${H}${monthName(m.month)}${HE}<button class="arrow" data-do="go" data-to="${link(shiftMonth(m.month, 1))}" aria-label="Następny miesiąc">›</button></div>
      <div class="sums"><span>Przepracowano <b>${hm(s.work)}</b></span><span>Norma <b>${hm(s.norm)}</b></span>${s.absence > 0 && html`<span>Nieobecności <b>${hm(s.absence)}</b></span>`}${s.over > 0 && html`<span class="bad">Ponad normę dnia <b>${hm(s.over)}</b></span>`}${s.missing > 0 && html`<span class="bad">Dni bez wpisu <b>${s.missing}</b></span>`}</div>
    </div>${stamp && html`<div class="stamp ${m.status}">${stamp}<small>${when(m.changed_at).split(',')[0]}</small></div>`}</div>
    ${m.status === 'returned' && html`<p class="notice"><strong>Do poprawy:</strong> ${m.comment}</p>`}
    <ul class="days"><li class="scale" aria-hidden="true"><span></span><span></span><svg>${[0, 6, 12, 18, 24].map(h => html`<text x="${h / 24 * 100}%" y="12" text-anchor="${h === 0 ? 'start' : h === 24 ? 'end' : 'middle'}">${h}</text>`)}</svg><span>Od – do</span><span class="total">Razem</span><span></span></li>${rows}</ul>
    <div class="legend"><span><i></i>w normie dnia</span><span><i class="r"></i>ponad normę dnia</span></div>
    <div class="card-foot"><button class="btn" data-do="print">Drukuj kartę</button><div class="actions">
      ${!admin && ['open', 'returned'].includes(m.status) && m.month <= m.today.slice(0, 7) && html`<button class="btn main" data-do="submit-month">Wyślij do zatwierdzenia</button>`}
      ${admin && ['submitted', 'approved'].includes(m.status) && html`<button class="btn" data-do="return-month">${m.status === 'approved' ? 'Otwórz do poprawy' : 'Zwróć do poprawy'}</button>`}
      ${admin && m.status === 'submitted' && html`<button class="btn main" data-do="approve-month">Zatwierdź kartę</button>`}
    </div></div></section>`;
}

const projectOptions = (list, sel) => html`<option value="">Bez projektu</option>${list.filter(p => p.active || p.id === sel).map(p => html`<option value="${p.id}" ${p.id === sel && html`selected`}>${p.name}</option>`)}`;

const VIEWS = {
  async karta(ym, uid) {
    if (!/^20\d\d-(0[1-9]|1[0-2])$/.test(ym || '')) ym = isoToday().slice(0, 7);
    const other = me.role === 'admin' && uid && +uid !== me.id;
    const m = await api('GET', `/month/${ym}${other ? `?user=${+uid}` : ''}`);
    const p = other ? null : await api('GET', '/punch');
    return () => {
      state = { m, other };
      const editable = m.status !== 'approved' && (other || m.status !== 'submitted');
      const inside = p?.open;
      shell(other ? 'zespol' : 'karta', other ? m.user.name : 'Moja karta', html`
        ${other ? html`<div class="head"><div><h1>${m.user.name}</h1><p class="soft">${m.user.position}</p></div><a class="btn noprint" href="#/zespol/${ym}">Wróć do zespołu</a></div>`
        : html`<section class="punch" aria-label="Odbijanie wejścia i wyjścia"><div class="clock" aria-hidden="true"></div>
          <div class="state">${inside ? html`<strong>W pracy od ${inside.start}${inside.date !== m.today ? `, ${niceDate(inside.date)}` : ''}</strong><p class="soft">${inside.project || 'Bez projektu'}</p>` : html`<strong>Dzień dobry, ${me.name.split(' ')[0]}</strong><p class="soft">Odbij wejście albo wpisz godziny w karcie poniżej.</p>`}</div>
          <form>${!inside && m.projects.some(x => x.active) && html`<label>Projekt<select name="project_id">${projectOptions(m.projects.filter(x => x.active), p.last_project)}</select></label>`}
          <button class="btn main" type="submit">${inside ? 'Odbij wyjście' : 'Odbij wejście'}</button></form></section>`}
        ${monthCard(m, { admin: other, editable, heading: other ? 'h2' : 'h1' })}`);
      if (!other) {
        runClock();
        onSubmit($('.punch form'), async d => {
          const r = await api('POST', '/punch', { action: inside ? 'out' : 'in', ...d });
          toast(`${inside ? 'Odbito wyjście' : 'Odbito wejście'} o ${r.time}`);
          await refresh();
        });
      }
    };
  },

  async zespol(ym) {
    if (!/^20\d\d-(0[1-9]|1[0-2])$/.test(ym || '')) ym = isoToday().slice(0, 7);
    const t = await api('GET', `/admin/team/${ym}`);
    return () => {
      const wait = t.rows.filter(r => r.status === 'submitted').length;
      shell('zespol', 'Zespół', html`
        <div class="head"><div class="month"><button class="arrow" data-do="go" data-to="#/zespol/${shiftMonth(ym, -1)}" aria-label="Poprzedni miesiąc">‹</button><h1>${monthName(ym)}</h1><button class="arrow" data-do="go" data-to="#/zespol/${shiftMonth(ym, 1)}" aria-label="Następny miesiąc">›</button></div>
          <a class="btn" href="/api/admin/month/${ym}/csv" download>Pobierz do Excela</a></div>
        <section class="now"><h2>${t.present.length ? 'Teraz w pracy' : 'Nikt nie ma teraz odbitego wejścia'}</h2>
          ${t.present.length > 0 && html`<ul>${t.present.map(p => html`<li><strong>${p.name}</strong> <span class="${p.date === t.today ? 'soft' : 'bad'}">od ${p.start}${p.date !== t.today ? `, ${niceDate(p.date)}` : ''}</span></li>`)}</ul>`}
          ${t.away.length > 0 && html`<p class="soft">Nieobecni dziś: ${t.away.map(a => a.name).join(', ')}</p>`}</section>
        <section class="sheet"><h2>${wait ? `${plural(wait, 'karta czeka', 'karty czekają', 'kart czeka')} na zatwierdzenie` : 'Karty pracowników'}</h2>
          <div class="wrap"><table><thead><tr><th>Pracownik</th><th class="r">Godziny</th><th class="r">Norma</th><th class="r">Saldo</th><th class="r">Ponad normę dnia</th><th>Do wyjaśnienia</th><th>Karta</th></tr></thead><tbody>
          ${t.rows.map(r => html`<tr><td><a class="link" href="#/karta/${ym}/${r.id}"><strong>${r.name}</strong></a><small>${r.position}</small></td>
            <td class="r">${hm(r.work)}</td><td class="r">${hm(r.norm)}</td><td class="r">${signed(r.balance)}</td><td class="r ${r.over ? 'bad' : ''}">${r.over ? hm(r.over) : ''}</td>
            <td>${r.missing > 0 && html`<div>${plural(r.missing, 'dzień', 'dni', 'dni')} bez wpisu</div>`}${r.warnings > 0 && html`<div>${plural(r.warnings, 'uwaga', 'uwagi', 'uwag')}</div>`}</td>
            <td><span class="tag ${STATUS[r.status][1]}">${STATUS[r.status][0]}</span></td></tr>`)}</tbody></table></div>
          ${!t.rows.length && html`<p class="empty">W tym miesiącu nikt jeszcze nie pracował.</p>`}</section>`);
    };
  },

  async uzytkownicy() {
    users = await api('GET', '/admin/users');
    return () => {
      const active = users.filter(u => !u.blocked_at).length;
      shell('uzytkownicy', 'Użytkownicy', html`
        <div class="head"><div><h1>Użytkownicy</h1><p class="soft">${plural(active, 'aktywne konto', 'aktywne konta', 'aktywnych kont')}, ${plural(users.length - active, 'zablokowane', 'zablokowane', 'zablokowanych')}</p></div><button class="btn main" data-do="user">Dodaj użytkownika</button></div>
        <section class="sheet"><label class="noprint">Szukaj<input type="search" id="find" placeholder="Nazwisko, login lub stanowisko"></label>
        <div class="wrap"><table id="users"><thead><tr><th>Osoba</th><th>Login</th><th>Uprawnienia</th><th>Ostatnie logowanie</th><th>Konto</th><th></th></tr></thead><tbody>
        ${users.map(u => html`<tr class="${u.blocked_at ? 'blocked' : ''}"><td><strong>${u.name}</strong><small>${u.position}</small></td><td>${u.login}</td><td>${u.role === 'admin' ? 'Administrator' : 'Pracownik'}</td>
          <td class="num">${when(u.last_login)}</td>
          <td>${u.blocked_at ? html`<span class="tag red">Zablokowane</span><small>${u.blocked_reason}</small>` : u.must_change ? html`<span class="tag">Hasło tymczasowe</span>` : u.sessions ? html`<span class="tag ink">Online</span>` : html`<span class="tag">Aktywne</span>`}</td>
          <td><div class="actions"><button class="btn small" data-do="user" data-id="${u.id}" aria-label="Edytuj: ${u.name}">Edytuj</button>${u.id !== me.id && (u.blocked_at ? html`<button class="btn small" data-do="unblock" data-id="${u.id}" aria-label="Odblokuj: ${u.name}">Odblokuj</button>` : html`<button class="btn small danger" data-do="block" data-id="${u.id}" aria-label="Zablokuj: ${u.name}">Zablokuj</button>`)}</div></td></tr>`)}
        </tbody></table></div><p class="empty" id="none" hidden>Nikt nie pasuje do wyszukiwania.</p></section>`);
      $('#find').addEventListener('input', e => {
        const q = e.target.value.trim().toLowerCase();
        let shown = 0;
        document.querySelectorAll('#users tbody tr').forEach((tr, i) => { const u = users[i]; tr.hidden = !`${u.name} ${u.login} ${u.position}`.toLowerCase().includes(q); shown += !tr.hidden; });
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
        <div class="head"><div><h1>Logowania</h1><p class="soft">Historia jest usuwana po ${d.keep_days} dniach.</p></div><a class="btn" href="/api/admin/logins/csv?${f}" download>Pobierz do Excela</a></div>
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
    const [projects, log] = await Promise.all([api('GET', '/admin/projects'), api('GET', `/admin/audit?page=${+page || 0}`)]);
    return () => {
      state = { projects };
      shell('ustawienia', 'Ustawienia', html`<h1>Ustawienia</h1><div class="two">
        <section class="sheet"><h2>Projekty i miejsca pracy</h2><form class="form" id="new-project">${errorBox}<label>Nazwa nowego projektu<input name="name" maxlength="100" required></label><div><button class="btn main" type="submit">Dodaj projekt</button></div></form>
          <table><tbody>${projects.map(p => html`<tr><td>${p.active ? p.name : html`<span class="soft">${p.name} (ukryty)</span>`}</td><td class="r"><button class="btn small" data-do="toggle-project" data-id="${p.id}" aria-label="${p.active ? 'Ukryj' : 'Przywróć'}: ${p.name}">${p.active ? 'Ukryj' : 'Przywróć'}</button></td></tr>`)}</tbody></table></section>
        <section class="sheet"><h2>Firma</h2><form class="form" id="company">${errorBox}<label>Nazwa firmy<input name="company" value="${me.company}" maxlength="100" required><span class="hint">Widoczna na stronie logowania i w nagłówku.</span></label><div><button class="btn main" type="submit">Zapisz nazwę</button></div></form></section></div>
        <section class="sheet"><h2>Dziennik zmian</h2><div class="wrap"><table><thead><tr><th>Czas</th><th>Kto</th><th>Co</th><th>Kogo dotyczy</th><th>Szczegóły</th></tr></thead><tbody>
          ${log.rows.map(r => html`<tr><td class="num">${when(r.at)}</td><td>${r.actor}</td><td><strong>${r.action}</strong></td><td>${r.target}</td><td>${r.detail}</td></tr>`)}</tbody></table></div>
          ${!log.rows.length && html`<p class="empty">Nie ma jeszcze żadnych zmian.</p>`}
          <div class="pager">${log.page > 0 && html`<a class="btn small" href="#/ustawienia/${log.page - 1}">Nowsze</a>`}<span class="soft">Razem: ${log.total}</span>${(log.page + 1) * 50 < log.total && html`<a class="btn small" href="#/ustawienia/${log.page + 1}">Starsze</a>`}</div></section>`);
      onSubmit($('#new-project'), async d => { await api('POST', '/admin/projects', d); toast('Dodano projekt'); await refresh(); });
      onSubmit($('#company'), async d => { await api('PUT', '/admin/company', d); me = await api('GET', '/me'); toast('Zapisano nazwę'); await refresh(); });
    };
  },
};

// ---------- okna ----------
function entryDialog(date, id) {
  const { m, other } = state, day = m.days.find(d => d.date === date), old = day.entries.find(e => e.id === +id);
  const future = date > m.today, kind = old?.kind || (future ? 'urlop' : 'praca');
  const last = m.days.filter(d => d.date < date).flatMap(d => d.entries).filter(e => e.kind === 'praca' && e.end).at(-1);
  const fresh = !old && !day.entries.length ? last : null;
  const kinds = Object.entries(KINDS).filter(([k]) => k === 'praca' ? !future : day.workday || old?.kind === k);
  openDialog(`${niceDate(date)}, ${DAYS[day.weekday]}`, html`<form class="form">${errorBox}
    <label>Rodzaj<select name="kind">${kinds.map(([k, t]) => html`<option value="${k}" ${k === kind && html`selected`}>${t}</option>`)}</select></label>
    <div class="form" data-for="praca"><div class="pair"><label>Od<input type="time" name="start" value="${old?.start || fresh?.start || ''}"></label><label>Do<input type="time" name="end" value="${old?.end || (old ? '' : fresh?.end) || ''}"></label></div>
      <p id="length" class="soft" aria-live="polite"></p>
      <label>Przerwa niewliczana do czasu pracy (min)<input type="number" name="break_min" min="0" max="600" step="1" inputmode="numeric" value="${old?.break_min ?? fresh?.break_min ?? 0}"><span class="hint">Ustawowej 15-minutowej przerwy nie odejmuj, jest wliczana do czasu pracy.</span></label>
      <label>Projekt<select name="project_id">${projectOptions(m.projects, old ? old.project_id : last?.project_id)}</select></label></div>
    <div class="form" data-for="absence"><div class="pair">${!old && html`<label>Do dnia<input type="date" name="until" value="${date}" min="${date}"><span class="hint">Dni wolne zostaną pominięte.</span></label>`}
      <label>Godzin dziennie<input type="number" name="hours" min="0.25" max="${m.user.daily_norm / 60}" step="0.25" value="${(old && old.kind !== 'praca' ? old.minutes : m.user.daily_norm) / 60}"></label></div></div>
    <label>Uwagi<input name="note" maxlength="300" value="${old?.note || ''}"></label>
    <div class="actions"><button class="btn main" type="submit">Zapisz</button>${closeBtn()}${old && html`<button type="submit" class="btn danger" value="delete" formnovalidate>Usuń wpis</button>`}</div></form>`);
  const form = $('form', dialog), f = form.elements;
  const update = () => {
    const work = f.kind.value === 'praca';
    form.querySelectorAll('[data-for]').forEach(x => { x.hidden = (x.dataset.for === 'praca') !== work; x.querySelectorAll('input').forEach(i => { i.disabled = x.hidden; }); });
    f.start.required = f.end.required = work;
    const a = f.start.value, b = f.end.value;
    if (!a || !b || a === b) { $('#length').textContent = ''; return; }
    const night = b < a, len = toMin(b) - toMin(a) + (night ? 1440 : 0) - (+f.break_min.value || 0);
    $('#length').textContent = `Razem ${hm(len)}${night ? ', koniec następnego dnia' : ''}`;
    $('#length').className = len > 960 || len <= 0 ? 'bad' : 'soft';
  };
  form.addEventListener('input', update); update();
  onSubmit(form, async (d, btn) => {
    if (btn?.value === 'delete') { await api('DELETE', `/entries/${old.id}`); toast('Usunięto wpis'); }
    else {
      const body = { ...d, date };
      if (d.kind !== 'praca') body.minutes = Math.round(+d.hours * 60);
      if (other) body.user = m.user.id;
      const r = await api(old ? 'PUT' : 'POST', old ? `/entries/${old.id}` : '/entries', body);
      toast(r.count > 1 ? `Zapisano ${plural(r.count, 'dzień', 'dni', 'dni')}` : 'Zapisano wpis');
    }
    dialog.close(); await refresh();
  });
}

function userDialog(id) {
  const u = users.find(x => x.id === +id);
  openDialog(u ? u.name : 'Nowy użytkownik', html`<form class="form" autocomplete="off">${errorBox}
    <label>Imię i nazwisko<input name="name" value="${u?.name || ''}" maxlength="100" required></label>
    <div class="pair"><label>Login<input name="login" value="${u?.login || ''}" autocapitalize="none" spellcheck="false" required><span class="hint">Na przykład jan.kowalski</span></label><label>Stanowisko<input name="position" value="${u?.position || ''}" maxlength="100"></label></div>
    <div class="pair"><label>Norma dzienna (h)<input type="number" name="norm" min="0.5" max="8" step="0.25" value="${(u?.daily_norm || 480) / 60}" required><span class="hint">Pełny etat to 8, pół etatu 4.</span></label><label>Pracuje od<input type="date" name="start_date" value="${u?.start_date || isoToday()}" required></label></div>
    <label>Uprawnienia<select name="role" ${u?.id === me.id && html`disabled`}><option value="pracownik">Pracownik: tylko własna karta</option><option value="admin" ${u?.role === 'admin' && html`selected`}>Administrator: cały panel</option></select></label>
    <div class="actions"><button class="btn main" type="submit">${u ? 'Zapisz zmiany' : 'Dodaj użytkownika'}</button>${closeBtn()}${u && u.id !== me.id && html`<button type="button" class="btn" data-do="reset" data-id="${u.id}">Nadaj nowe hasło</button>`}</div></form>`);
  onSubmit($('form', dialog), async d => {
    const body = { role: me.role, ...d, daily_norm: Math.round(+d.norm * 60) };
    const password = u ? '' : tempPassword();
    if (!u) Object.assign(body, await newCredentials(password));
    const r = await api(u ? 'PUT' : 'POST', `/admin/users${u ? `/${u.id}` : ''}`, body);
    if (u?.id === me.id) me = await api('GET', '/me');
    if (u) { dialog.close(); toast('Zapisano zmiany'); } else secretDialog('Dodano użytkownika', { ...r, password });
    await refresh();
  });
}
const secretDialog = (title, r) => openDialog(title, html`<div class="form"><p>Login: <strong>${r.login}</strong></p><div><p class="label">Hasło tymczasowe</p><p class="secret">${r.password}</p></div><p>Przekaż je tej osobie. Po zamknięciu okna nie będzie można go odczytać. Przy pierwszym logowaniu system poprosi o ustawienie własnego hasła.</p><div class="actions"><button class="btn main" data-do="close">Gotowe</button></div></div>`);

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
  entry: d => entryDialog(d.date, d.id),
  user: d => userDialog(d.id),
  async logout() { await api('POST', '/logout'); me = null; history.replaceState(null, '', '/'); gate(); },
  password() {
    openDialog('Zmień hasło', html`<form class="form">${errorBox}${passwordFields}<p class="hint">Inne urządzenia zostaną wylogowane.</p><div class="actions"><button class="btn main" type="submit">Zmień hasło</button>${closeBtn()}</div></form>`);
    onSubmit($('form', dialog), async d => { await savePassword(d); dialog.close(); toast('Zmieniono hasło'); });
  },
  'submit-month'() {
    const { m } = state, left = m.month === m.today.slice(0, 7) && m.days.some(d => d.workday && d.date > m.today);
    const info = [m.summary.missing ? `Dni robocze bez wpisu: ${m.summary.missing}.` : '', left ? 'Miesiąc jeszcze trwa.' : '', 'Po wysłaniu nie zmienisz wpisów, dopóki administrator nie zwróci karty.'].filter(Boolean).join(' ');
    confirmDialog(`Wysłać kartę: ${monthName(m.month).toLowerCase()}?`, info, 'Wyślij do zatwierdzenia', async () => { await api('POST', `/month/${m.month}/submit`); toast('Wysłano kartę'); });
  },
  'approve-month'() {
    const { m } = state, s = m.summary;
    const info = `${m.user.name}: ${hm(s.work)} pracy przy normie ${hm(s.norm)}.${s.missing ? ` Dni bez wpisu: ${s.missing}.` : ''}${s.warnings ? ` Uwagi do wyjaśnienia: ${s.warnings}.` : ''}`;
    confirmDialog('Zatwierdzić kartę?', info, 'Zatwierdź kartę', async () => { await api('POST', `/admin/month/${m.month}`, { user: m.user.id, action: 'approve' }); toast('Zatwierdzono kartę'); });
  },
  'return-month'() {
    const { m } = state;
    confirmDialog('Zwrócić kartę do poprawy?', `${m.user.name} zobaczy Twój komentarz i znów będzie mieć możliwość edycji.`, 'Zwróć do poprawy', async t => { await api('POST', `/admin/month/${m.month}`, { user: m.user.id, action: 'return', comment: t }); toast('Zwrócono kartę'); }, { field: 'Co poprawić' });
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
  async 'toggle-project'(d) {
    const p = state.projects.find(x => x.id === +d.id);
    await api('PUT', `/admin/projects/${p.id}`, { name: p.name, active: !p.active });
    toast(p.active ? 'Ukryto projekt' : 'Przywrócono projekt');
    await refresh();
  },
};
document.addEventListener('click', async e => {
  const b = e.target.closest('[data-do]');
  if (!b) return;
  try { await ACTIONS[b.dataset.do](b.dataset); } catch (x) { toast(x.message); }
});
addEventListener('hashchange', () => { dialog.close(); if (me) { route(); scrollTo(0, 0); } });

try { me = await api('GET', '/me'); enter(); } catch { gate(); }
