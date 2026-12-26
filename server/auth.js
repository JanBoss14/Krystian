// Tylko Web Crypto, żeby ten sam kod działał w Node.js i w Cloudflare bez dodatkowych ustawień.
const enc = new TextEncoder();
const b64 = bytes => btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
const sha = async s => b64(new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(s))));
// Porównanie w stałym czasie; obie strony to skróty tej samej długości.
const equal = (a, b) => {
  let diff = a.length ^ b.length;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
};

// Klucz z przeglądarki ma 256 bitów i powstał z PBKDF2 (public/password.js),
// więc po stronie serwera wystarcza szybki skrót.
export const storeKey = async (salt, key) => `${salt}.${await sha(key)}`;
export const saltOf = stored => stored.split('.')[0];
export const verifyKey = async (key, stored) => equal(await sha(key), stored.split('.')[1]);
export const sameSecret = async (a, b) => equal(await sha(a), await sha(b));

// Sól dla nieistniejącego loginu jest stała, żeby nie zdradzać, które konta istnieją.
export async function fakeSalt(secret, login) {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return b64(new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(login.toLowerCase()))).subarray(0, 16));
}

export const newToken = () => b64(crypto.getRandomValues(new Uint8Array(32)));
export const hashToken = sha;
