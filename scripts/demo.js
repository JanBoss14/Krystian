// Uruchamia aplikację z przykładowymi danymi w osobnej bazie: npm run demo
import { rmSync } from 'node:fs';
import { createServer } from '../server/node.js';
import { storeKey } from '../server/auth.js';
import { newCredentials } from '../public/password.js';
import * as T from '../server/time.js';

const file = 'data/demo.db';
for (const s of ['', '-wal', '-shm']) rmSync(file + s, { force: true });
const PASS = 'demo-karta-2026';
const app = await createServer({ dbFile: file });
const { db } = app, cred = await newCredentials(PASS), hash = await storeKey(cred.salt, cred.key), now = Date.now(), today = T.today();
const thisMonth = today.slice(0, 7), prevMonth = T.addDays(`${thisMonth}-01`, -1).slice(0, 7);
db.run(`UPDATE settings SET value = 'Firma Przykładowa' WHERE key = 'company'`);
db.run(`INSERT INTO users (login,name,position,role,start_date,pass_hash,must_change,created_at) VALUES ('admin','Marta Zielińska','Kadry','admin','2023-02-01',?,0,?)`, hash, now);
for (const p of ['Magazyn Poznań', 'Montaż u klienta', 'Biuro', 'Szkolenia']) db.run('INSERT INTO projects (name) VALUES (?)', p);
const people = [
  ['anna.kowalska', 'Anna Kowalska', 'Koordynatorka magazynu', 480, '07:00', 1],
  ['piotr.wisniewski', 'Piotr Wiśniewski', 'Monter', 480, '06:00', 2],
  ['ewa.lewandowska', 'Ewa Lewandowska', 'Księgowość, pół etatu', 240, '09:00', 3],
  ['tomasz.wojcik', 'Tomasz Wójcik', 'Magazynier, zmiana nocna', 480, '22:00', 1],
  ['karol.mazur', 'Karol Mazur', 'Monter', 480, '08:00', 2],
];
const agents = ['Mozilla/5.0 (Windows NT 10.0) Chrome/140 Safari/537', 'Mozilla/5.0 (iPhone) Version/19 Safari/604', 'Mozilla/5.0 (Linux; Android 15) Chrome/140 Mobile Safari/537'];
const add = (id, date, start, len, proj, note = '') => {
  const from = T.at(date, start), to = from + len * 60000;
  db.run(`INSERT INTO entries (user_id,date,kind,start,end,start_ts,end_ts,minutes,project_id,note,updated_at) VALUES (?,?,'praca',?,?,?,?,?,?,?,?)`, id, date, start, T.timeOf(to), from, to, len, proj, note, now);
};
const ids = people.map(([login, name, pos, norm, start, proj], i) => {
  const id = Number(db.run(`INSERT INTO users (login,name,position,role,daily_norm,start_date,pass_hash,must_change,created_at) VALUES (?,?,?,'pracownik',?,'2025-01-02',?,0,?)`, login, name, pos, norm, hash, now).lastInsertRowid);
  const blocked = i === 4;
  [...T.monthDays(prevMonth), ...T.monthDays(thisMonth)].filter(d => d < today && T.isWorkday(d)).forEach((d, n) => {
    if (blocked && d > `${prevMonth}-14`) return;
    if (n % 17 === 11) return db.run(`INSERT INTO entries (user_id,date,kind,minutes,updated_at) VALUES (?,?,?,?,?)`, id, d, i % 2 ? 'urlop' : 'chorobowe', norm, now);
    if (i === 1 && n % 13 === 6) return;
    add(id, d, start, norm + (n % 6 === 3 ? 90 : 0), proj, n % 6 === 3 ? 'Późna dostawa' : '');
    const at = T.at(d, start) - 240000;
    if (n % 9 === 5) db.run('INSERT INTO logins (at,user_id,login,result,ip,ua) VALUES (?,?,?,?,?,?)', at - 60000, id, login, 'wrong', `10.0.0.${20 + i}`, agents[i % 3]);
    db.run('INSERT INTO logins (at,user_id,login,result,ip,ua) VALUES (?,?,?,?,?,?)', at, id, login, 'ok', `10.0.0.${20 + i}`, agents[i % 3]);
  });
  return id;
});
db.run(`UPDATE users SET blocked_at = ?, blocked_reason = 'Koniec umowy' WHERE id = ?`, now, ids[4]);
const setM = (id, s, c = '') => db.run('INSERT INTO months VALUES (?,?,?,?,?,1)', id, prevMonth, s, c, now);
setM(ids[0], 'approved'); setM(ids[1], 'returned', 'Brakuje wpisów w dwóch dniach. Uzupełnij je lub dodaj urlop.'); setM(ids[2], 'submitted'); setM(ids[3], 'submitted');
if (T.timeOf(now) >= '01:00') {
  const open = Math.floor(now / 60000) * 60000 - 45 * 60000;
  db.run(`INSERT INTO entries (user_id,date,kind,start,start_ts,project_id,updated_at) VALUES (?,?,'praca',?,?,1,?)`, ids[0], today, T.timeOf(open), open, now);
}
// Demo słucha tylko lokalnie, bo hasło jest jawne.
const port = Number(process.env.PORT) || 3000;
app.server.listen(port, '127.0.0.1', () => console.log(`Wersja demonstracyjna: http://localhost:${port}\n  administrator: admin\n  pracownik:     anna.kowalska\n  hasło:         ${PASS}`));
