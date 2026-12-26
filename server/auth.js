import { Buffer } from 'node:buffer';
import { randomBytes, timingSafeEqual, createHash, createHmac } from 'node:crypto';

const sha = s => createHash('sha256').update(s).digest();

// Klucz z przeglądarki ma 256 bitów i powstał z PBKDF2 (public/password.js),
// więc po stronie serwera wystarcza szybki skrót.
export const storeKey = (salt, key) => `${salt}.${sha(key).toString('base64url')}`;
export const saltOf = stored => stored.split('.')[0];
export const verifyKey = (key, stored) => timingSafeEqual(sha(key), Buffer.from(stored.split('.')[1], 'base64url'));
export const sameSecret = (a, b) => timingSafeEqual(sha(a), sha(b));

// Sól dla nieistniejącego loginu jest stała, żeby nie zdradzać, które konta istnieją.
export const fakeSalt = (secret, login) => createHmac('sha256', secret).update(login.toLowerCase()).digest().subarray(0, 16).toString('base64url');

export const newToken = () => randomBytes(32).toString('base64url');
export const hashToken = t => sha(t).toString('hex');
