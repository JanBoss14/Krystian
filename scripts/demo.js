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
db.run(`UPDATE settings SET value = 'Zespół Szkół Przykładowych' WHERE key = 'company'`);
const add = (login, first, last, pensum, role = 'pracownik') => {
  const id = Number(db.run(`INSERT INTO users (login,name,role,start_date,pass_hash,must_change,created_at) VALUES (?,?,?,?,?,0,?)`, login, `${first} ${last}`, role, today, hash, now).lastInsertRowid);
  db.run('INSERT INTO staff VALUES (?,?,?,?,?)', id, first, last, `${login}@example.com`, pensum);
  return id;
};
add('admin', 'Marta', 'Zielińska', null, 'admin');
const boss = add('dyrektor', 'Jan', 'Dąbrowski', null);
db.run('INSERT INTO approvers SELECT ?, id FROM departments', boss);
const people = [['anna.kowalska', 'Anna', 'Kowalska', 18, [1, 5]], ['piotr.wisniewski', 'Piotr', 'Wiśniewski', 20, [2]], ['ewa.lewandowska', 'Ewa', 'Lewandowska', 18, [3, 4, 5]], ['tomasz.wojcik', 'Tomasz', 'Wójcik', 22, [7]], ['karol.mazur', 'Karol', 'Mazur', 18, [6]]];
const off = d => T.holiday(d) || db.get('SELECT 1 FROM closures WHERE ? BETWEEN date_from AND date_to', d);
people.forEach(([login, first, last, pensum, schools], i) => {
  const id = add(login, first, last, pensum);
  for (const month of [prevMonth, thisMonth]) T.monthDays(month).filter(d => d <= today && !off(d)).forEach((d, n) => {
    const day = new Date(d).getUTCDay();
    if (day % 6 === 0 && !(i === 4 && day === 6)) return;
    const s = schools[n % schools.length], ok = month === prevMonth && i < 2;
    db.run('INSERT INTO hours VALUES (?,?,?,?,?,?,?,?)', id, d, s, 3 + (n + i) % 3, n % 7 === i ? 2 : 0, ok ? boss : null, ok ? now : null, now);
  });
});
// Demo słucha tylko lokalnie, bo hasło jest jawne.
const port = Number(process.env.PORT) || 3000;
app.server.listen(port, '127.0.0.1', () => console.log(`Wersja demonstracyjna: http://localhost:${port}\n  administrator: admin\n  akceptujący:   dyrektor\n  pracownik:     anna.kowalska\n  hasło:         ${PASS}`));
