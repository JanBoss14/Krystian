// Kalendarz i czas pracy. Wszystkie godziny liczymy w strefie firmy,
// niezależnie od strefy serwera (w Cloudflare zawsze jest to UTC).
let clock;
export function setZone(timeZone = 'Europe/Warsaw') {
  clock = new Intl.DateTimeFormat('en-GB', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
}
setZone();

const pad = n => String(n).padStart(2, '0');
const local = ts => Object.fromEntries(clock.formatToParts(ts).map(p => [p.type, p.value]));
export const dateOf = ts => { const p = local(ts); return `${p.year}-${p.month}-${p.day}`; };
export const timeOf = ts => { const p = local(ts); return `${p.hour}:${p.minute}`; };
export const today = () => dateOf(Date.now());

// Data i godzina w strefie firmy jako znacznik czasu. Godzina powtórzona przy
// zmianie czasu na zimowy oznacza jej pierwsze wystąpienie.
const DAY = 86_400_000;
const offset = ts => { const p = local(ts); return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(ts / 1000) * 1000; };
export function at(date, time) {
  const utc = Date.parse(`${date}T${time}Z`), before = offset(utc - DAY), after = offset(utc + DAY);
  const first = utc - before, second = utc - after;
  return offset(first) === before || offset(second) !== after ? first : second;
}

// Same daty liczymy w UTC, bez udziału strefy.
export const addDays = (date, n) => {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
};

export const isDate = s => typeof s === 'string' && /^\d{4}-\d\d-\d\d$/.test(s) && addDays(s, 0) === s;
export const isMonth = s => typeof s === 'string' && /^20\d\d-(0[1-9]|1[0-2])$/.test(s);
export const isTime = s => typeof s === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(s);
export const weekday = date => new Date(`${date}T00:00Z`).getUTCDay();

// Początek i koniec jako znaczniki czasu. Koniec wcześniejszy od początku
// oznacza następny dzień; zmiana czasu letniego liczy się prawidłowo.
export function span(date, start, end) {
  return [at(date, start), at(end < start ? addDays(date, 1) : date, end)];
}

function easter(y) {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = b >> 2, e = b % 4;
  const g = Math.floor((8 * b + 13) / 25), h = (19 * a + b - d - g + 15) % 30;
  const i = c >> 2, k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  return `${y}-${pad(month)}-${pad(((h + l - 7 * m + 114) % 31) + 1)}`;
}

// Art. 1 ustawy z 18.01.1951 r. o dniach wolnych od pracy (Dz.U. 2025 poz. 296).
const cache = new Map();
export function holidays(year) {
  if (cache.has(year)) return cache.get(year);
  const e = easter(year);
  const map = {
    [`${year}-01-01`]: 'Nowy Rok',
    [`${year}-01-06`]: 'Trzech Króli',
    [e]: 'Wielkanoc',
    [addDays(e, 1)]: 'Poniedziałek Wielkanocny',
    [`${year}-05-01`]: 'Święto Państwowe',
    [`${year}-05-03`]: 'Święto Trzeciego Maja',
    [addDays(e, 49)]: 'Zielone Świątki',
    [addDays(e, 60)]: 'Boże Ciało',
    [`${year}-08-15`]: 'Wniebowzięcie NMP',
    [`${year}-11-01`]: 'Wszystkich Świętych',
    [`${year}-11-11`]: 'Święto Niepodległości',
    [`${year}-12-25`]: 'Boże Narodzenie',
    [`${year}-12-26`]: 'Drugi dzień Bożego Narodzenia',
  };
  if (year >= 2025) map[`${year}-12-24`] = 'Wigilia'; // wolna od 1.02.2025 r.
  cache.set(year, map);
  return map;
}
export const holiday = date => holidays(Number(date.slice(0, 4)))[date] || null;
export const isWorkday = date => ![0, 6].includes(weekday(date)) && !holiday(date);

export function monthDays(ym) {
  const [y, m] = ym.split('-').map(Number);
  return Array.from({ length: new Date(Date.UTC(y, m, 0)).getUTCDate() }, (_, i) => `${ym}-${pad(i + 1)}`);
}

// Kalendarz miesiąca liczymy raz i pamiętamy: przy zestawieniu zespołu ten sam
// miesiąc jest potrzebny dla każdej osoby.
const months = new Map();
export function calendar(ym) {
  if (!months.has(ym)) {
    if (months.size > 48) months.clear();
    months.set(ym, monthDays(ym).map(date => {
      const w = weekday(date), off = holiday(date);
      // Art. 130 § 1–2 k.p. (Dz.U. 2026 poz. 1245): dni od poniedziałku do piątku,
      // minus jeden za każde święto w innym dniu niż niedziela (także w sobotę).
      const counts = (w >= 1 && w <= 5 ? 1 : 0) - (w !== 0 && off ? 1 : 0);
      return { date, weekday: w, holiday: off, workday: isWorkday(date), counts };
    }));
  }
  return months.get(ym);
}

export function monthNorm(ym, daily, from = '') {
  let days = 0;
  for (const d of calendar(ym)) if (d.date >= from) days += d.counts;
  return Math.max(0, days) * daily;
}
