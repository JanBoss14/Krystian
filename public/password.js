// Hasło nigdy nie opuszcza przeglądarki. Tu zamieniamy je kosztownym PBKDF2 na
// klucz, a serwer przechowuje tylko skrót tego klucza. Dzięki temu serwer prawie
// nic nie liczy i mieści się w darmowym planie Cloudflare.
const ITERATIONS = 600_000;
const b64 = bytes => btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');

export async function deriveKey(password, salt) {
  if (!globalThis.crypto?.subtle) throw new Error('Otwórz stronę przez HTTPS. Bez szyfrowanego połączenia logowanie nie działa.');
  const enc = new TextEncoder();
  const base = await crypto.subtle.importKey('raw', enc.encode(password.normalize('NFKC')), 'PBKDF2', false, ['deriveBits']);
  return b64(new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: enc.encode(salt), iterations: ITERATIONS }, base, 256)));
}

export async function newCredentials(password) {
  const salt = b64(crypto.getRandomValues(new Uint8Array(16)));
  return { salt, key: await deriveKey(password, salt) };
}

export function checkPassword(password, login) {
  if (password.length < 10) throw new Error('Nowe hasło musi mieć co najmniej 10 znaków.');
  if (password.toLowerCase().includes(login.toLowerCase())) throw new Error('Hasło nie może zawierać loginu.');
  if (new Set(password).size < 5) throw new Error('Hasło jest zbyt proste. Użyj więcej różnych znaków.');
}

// Bez znaków, które łatwo pomylić przy przepisywaniu z kartki.
const ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';
export function tempPassword() {
  let s = '';
  while (s.length < 12) for (const b of crypto.getRandomValues(new Uint8Array(16))) if (b < 248 && s.length < 12) s += ALPHABET[b % 31];
  return s.replace(/(.{4})(?=.)/g, '$1-');
}
