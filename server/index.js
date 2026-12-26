import { createServer } from './node.js';

const app = await createServer({
  dbFile: process.env.DB_FILE || 'data/karta.db',
  setupCode: process.env.SETUP_CODE || undefined,
  timeZone: process.env.APP_TZ,
  loginLogDays: Number(process.env.LOGIN_LOG_DAYS) || 365,
  trustProxy: process.env.TRUST_PROXY === '1',
  secureCookie: process.env.COOKIE_SECURE === '1',
});
const port = Number(process.env.PORT) || 3000;
app.server.listen(port, () => {
  console.log(`Karta godzin działa: http://localhost:${port}`);
  if (app.setupCode) console.log(`\nPierwsze uruchomienie. Kod startowy: ${app.setupCode}\nOtwórz stronę i załóż konto administratora.\n`);
});
for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => { app.close(); process.exit(0); });
