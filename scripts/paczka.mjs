// Buduje paczkę do ręcznego wrzucenia w Cloudflare Pages: npm run paczka
// Wynik: dist/strona/ (zawartość pliku ZIP) i kod startowy wypisany na ekranie.
// Kod jest zaszyty w _worker.js, którego Cloudflare nie udostępnia odwiedzającym.
import { build } from 'esbuild';
import { randomBytes } from 'node:crypto';
import { cpSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url)), out = `${root}dist/strona`;
rmSync(out, { recursive: true, force: true });
cpSync(`${root}public`, out, { recursive: true });
const code = process.env.SETUP_CODE || randomBytes(15).toString('hex').match(/.{5}/g).slice(0, 4).join('-');
const security = [...readFileSync(`${root}public/_headers`, 'utf8').matchAll(/^ +([\w-]+): (.+)$/gm)].map(m => [m[1], m[2].trim()]);
await build({ entryPoints: [`${root}server/pages.js`], outfile: `${out}/_worker.js`, bundle: true, format: 'esm', target: 'es2022', minify: true, charset: 'utf8',
  define: { PACKAGE_CODE: JSON.stringify(code), SECURITY: JSON.stringify(security) } });
writeFileSync(`${out}/_routes.json`, JSON.stringify({ version: 1, include: ['/*'], exclude: ['/fonts/*'] }));
console.log(`Paczka: dist/strona\nKod startowy: ${code}`);
