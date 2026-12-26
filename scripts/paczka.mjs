// Buduje paczkę do ręcznego wrzucenia w Cloudflare Pages: npm run paczka
// Wynik: dist/strona/ (zawartość pliku ZIP) i kod startowy wypisany na ekranie.
// Kod jest zaszyty w _worker.js, którego Cloudflare nie udostępnia odwiedzającym.
import { build } from 'esbuild';
import { randomBytes } from 'node:crypto';
import { cpSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { checkPassword, newCredentials } from '../public/password.js';
import { storeKey } from '../server/auth.js';

const root = fileURLToPath(new URL('..', import.meta.url)), out = `${root}dist/strona`;
rmSync(out, { recursive: true, force: true });
cpSync(`${root}public`, out, { recursive: true });
const code = process.env.SETUP_CODE || randomBytes(15).toString('hex').match(/.{5}/g).slice(0, 4).join('-');
// ADMIN_PASSWORD=... npm run paczka: konto admin gotowe od razu, bez kodu startowego.
// ADMIN_HASH: skrót z poprzedniej paczki, dzięki któremu aktualizacja nie rusza zmienionego hasła.
let admin = process.env.ADMIN_HASH || '';
if (process.env.ADMIN_PASSWORD) {
  checkPassword(process.env.ADMIN_PASSWORD, 'admin');
  const { salt, key } = await newCredentials(process.env.ADMIN_PASSWORD);
  admin = await storeKey(salt, key);
}
// dane/akceptujacy.json (poza repozytorium): { "login": ["BS1", "LO"] } albo "*" dla wszystkich szkół.
const rules = existsSync(`${root}dane/akceptujacy.json`) ? JSON.parse(readFileSync(`${root}dane/akceptujacy.json`, 'utf8')) : null;
const security = [...readFileSync(`${root}public/_headers`, 'utf8').matchAll(/^ +([\w-]+): (.+)$/gm)].map(m => [m[1], m[2].trim()]);
await build({ entryPoints: [`${root}server/pages.js`], outfile: `${out}/_worker.js`, bundle: true, format: 'esm', target: 'es2022', minify: true, charset: 'utf8',
  define: { PACKAGE_CODE: JSON.stringify(code), PACKAGE_ADMIN: JSON.stringify(admin), PACKAGE_APPROVERS: JSON.stringify(rules), SECURITY: JSON.stringify(security) } });
writeFileSync(`${out}/_routes.json`, JSON.stringify({ version: 1, include: ['/*'], exclude: ['/fonts/*'] }));
console.log(`Paczka: dist/strona\n${admin ? 'Login: admin, hasło z ADMIN_PASSWORD' : `Kod startowy: ${code}`}`);
