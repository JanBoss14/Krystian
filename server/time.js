// Kalendarz i czas pracy. Wszystkie godziny liczymy w strefie firmy,
// niezależnie od strefy ustawionej na serwerze.
process.env.TZ = process.env.APP_TZ || 'Europe/Warsaw';

const pad = n => String(n).padStart(2, '0');
export const iso = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const hhmm = d => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
export const today = () => iso(new Date());
export const addDays = (date, n) => {
  const [y, m, d] = date.split('-').map(Number);
  return iso(new Date(y, m - 1, d + n, 12));
};

export const isDate = s => typeof s === 'string' && /^\d{4}-\d\d-\d\d$/.test(s) && addDays(s, 0) === s;
export const isMonth = s => typeof s === 'string' && /^20\d\d-(0[1-9]|1[0-2])$/.test(s);
export const isTime = s => typeof s === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(s);
export const weekday = date => new Date(`${date}T12:00`).getDay();

// Początek i koniec jako znaczniki czasu. Koniec wcześniejszy od początku
// oznacza następny dzień; zmiana czasu letniego liczy się prawidłowo.
export function span(date, start, end) {
  const from = new Date(`${date}T${start}`).getTime();
  const to = new Date(`${end < start ? addDays(date, 1) : date}T${end}`).getTime();
  return [from, to];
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
  return Array.from({ length: new Date(y, m, 0).getDate() }, (_, i) => `${ym}-${pad(i + 1)}`);
}

// Art. 130 § 1–2 k.p. (Dz.U. 2026 poz. 1245): dni od poniedziałku do piątku razy
// norma dobowa, minus norma za każde święto wypadające w innym dniu niż niedziela
// (także w sobotę).
export function monthNorm(ym, daily, from) {
  let days = 0;
  for (const d of monthDays(ym)) {
    if (from && d < from) continue;
    const w = weekday(d);
    if (w >= 1 && w <= 5) days++;
    if (w !== 0 && holiday(d)) days--;
  }
  return Math.max(0, days) * daily;
}
