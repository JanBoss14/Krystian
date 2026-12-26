// Tygodnie rozliczeniowe i norma. Wspólne dla karty, raportu i testów.
const shift = (date, n) => { const d = new Date(`${date}T00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
export const weekday = date => new Date(`${date}T00:00Z`).getUTCDay();
export const round = n => Math.round(n * 100) / 100;

// Pełne tygodnie od poniedziałku do niedzieli obejmujące miesiąc. `locked` to
// dni wolne (data: nazwa); dni z sąsiednich miesięcy są zablokowane.
export function monthWeeks(ym, locked = {}) {
  const weeks = [];
  let date = `${ym}-01`;
  date = shift(date, -((weekday(date) + 6) % 7));
  while (date.slice(0, 7) <= ym) {
    const days = Array.from({ length: 7 }, (_, i) => {
      const d = shift(date, i), inMonth = d.startsWith(ym);
      return { date: d, weekday: weekday(d), inMonth, reason: locked[d] || '', open: inMonth && !locked[d] };
    });
    weeks.push({ from: date, to: days[6].date, days, share: days.filter(d => d.open && d.weekday % 6 !== 0).length / 5 });
    date = shift(date, 7);
  }
  return weeks;
}

// Norma tygodnia maleje o 1/5 za każdy zablokowany dzień od poniedziałku do piątku.
export const weekNorm = (week, pensum) => pensum ? round(pensum * week.share) : null;
export const overNorm = (total, norm) => norm === null ? null : round(Math.max(0, total - norm));

// Sumy osoby w miesiącu. `rows` to { date, p, d }, norma liczy się osobno w każdym tygodniu.
export function totals(rows, weeks, pensum) {
  const list = weeks.map(w => {
    const own = rows.filter(r => r.date >= w.from && r.date <= w.to), p = round(own.reduce((s, r) => s + r.p, 0)), d = round(own.reduce((s, r) => s + r.d, 0));
    const norm = weekNorm(w, pensum), total = round(p + d);
    return { from: w.from, to: w.to, p, d, total, norm, over: overNorm(total, norm) };
  });
  const sum = k => round(list.reduce((s, w) => s + (w[k] || 0), 0));
  return { weeks: list, p: sum('p'), d: sum('d'), total: sum('total'), norm: pensum ? sum('norm') : null, over: pensum ? sum('over') : null };
}
