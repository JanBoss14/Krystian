// Wdraża aplikację na konto Cloudflare krok po kroku. Uruchamiają go pliki
// WDROZ-Windows.bat i WDROZ-Mac.command.
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const say = s => console.log(`\n=== ${s}\n`);
const stop = s => { console.error(`\nNIE UDAŁO SIĘ: ${s}\n`); process.exit(1); };
const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 22 || (major === 22 && minor < 13)) stop(`Masz Node.js ${process.versions.node}, a potrzebna jest wersja 22.13 lub nowsza. Pobierz wersję LTS z https://nodejs.org`);

const output = join(tmpdir(), `karta-godzin-${process.pid}.json`);
const wrangler = (args, options = {}) => spawnSync(process.execPath, [join(root, 'node_modules/wrangler/bin/wrangler.js'), ...args],
  { cwd: root, stdio: 'inherit', ...options, env: { ...process.env, WRANGLER_SEND_METRICS: 'false', ...options.env } });
const ask = async q => {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const a = (await rl.question(q)).trim().toLowerCase();
  rl.close();
  return a;
};

say('Krok 1 z 4: pobieram potrzebne narzędzia (może potrwać kilka minut)');
if (spawnSync('npm', ['ci', '--no-fund', '--no-audit'], { cwd: root, stdio: 'inherit', shell: process.platform === 'win32' }).status !== 0) stop('Nie pobrano narzędzi. Sprawdź połączenie z internetem i uruchom ponownie.');

say('Krok 2 z 4: łączę z kontem Cloudflare');
const logged = () => { const r = wrangler(['whoami', '--json'], { stdio: 'pipe', encoding: 'utf8' }); try { const d = JSON.parse(r.stdout); return d.loggedIn ? d : null; } catch { return null; } };
let who = logged();
if (who) {
  const label = who.email || who.accounts?.map(a => a.name).join(', ') || 'nieznane konto';
  if (!['t', 'tak'].includes(await ask(`Ten komputer jest połączony z kontem: ${label}\nCzy wdrożyć aplikację na to konto? Wpisz t (tak) lub n (nie) i naciśnij Enter: `))) { wrangler(['logout']); who = null; }
}
if (!who) {
  console.log('Za chwilę otworzy się przeglądarka. Zaloguj się na właściwe konto Cloudflare i kliknij Allow.\n');
  if (wrangler(['login']).status !== 0 || !logged()) stop('Nie połączono z Cloudflare. Uruchom ponownie i zaloguj się w przeglądarce.');
}

say('Krok 3 z 4: wysyłam aplikację');
console.log('Jeśli pojawi się pytanie o adres workers.dev, wpisz y, a potem krótką nazwę firmy bez spacji i polskich liter.\n');
if (wrangler(['deploy'], { env: { WRANGLER_OUTPUT_FILE_PATH: output } }).status !== 0) stop('Cloudflare odrzucił wdrożenie. Powód jest w komunikacie powyżej. Najczęściej trzeba potwierdzić adres e-mail konta Cloudflare.');
let url = '';
if (existsSync(output)) {
  for (const line of readFileSync(output, 'utf8').split('\n').filter(Boolean)) url = JSON.parse(line).targets?.find(t => t.includes('workers.dev')) || url;
  rmSync(output);
}
if (url && !url.startsWith('http')) url = `https://${url}`;

say('Krok 4 z 4: ustawiam kod startowy');
// Nowy adres potrafi zacząć działać dopiero po chwili.
let info = null;
for (let i = 0; url && !info && i < 12; i++) {
  info = await fetch(`${url}/api/info`, { signal: AbortSignal.timeout(5000) }).then(r => r.ok ? r.json() : null).catch(() => null);
  if (!info) await new Promise(r => setTimeout(r, 5000));
}
const address = url || 'adres znajdziesz w komunikacie z kroku 3';
if (info && !info.setup) {
  console.log(`GOTOWE. Aplikacja została zaktualizowana, dane i hasła są bez zmian.\n\n  Adres: ${address}\n`);
} else {
  const code = randomBytes(15).toString('base64url');
  if (wrangler(['secret', 'put', 'SETUP_CODE'], { input: code, stdio: ['pipe', 'inherit', 'inherit'] }).status !== 0) stop('Nie zapisano kodu startowego. Uruchom ten plik jeszcze raz.');
  console.log(`\nGOTOWE. Zapisz te dane:\n\n  Adres strony: ${address}\n  Kod startowy: ${code}\n\nOtwórz adres, wpisz kod startowy i załóż konto administratora.\nPotem logujesz się jako: admin\n\nJeśli strona jeszcze się nie otwiera, odczekaj kilka minut.\n`);
}
