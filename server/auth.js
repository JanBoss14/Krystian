import { Buffer } from 'node:buffer';
import { scrypt, randomBytes, randomInt, timingSafeEqual, createHash } from 'node:crypto';
import { promisify } from 'node:util';

const kdf = promisify(scrypt);
const OPTS = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

export async function hashPassword(password) {
  const salt = randomBytes(16);
  const key = await kdf(password.normalize('NFKC'), salt, 32, OPTS);
  return `${salt.toString('base64')}.${key.toString('base64')}`;
}

export async function verifyPassword(password, stored) {
  const [salt, key] = stored.split('.').map(s => Buffer.from(s, 'base64'));
  const got = await kdf(password.normalize('NFKC'), salt, 32, OPTS);
  return timingSafeEqual(got, key);
}

export const newToken = () => randomBytes(32).toString('base64url');
export const hashToken = t => createHash('sha256').update(t).digest('hex');

// Bez znaków, które łatwo pomylić przy przepisywaniu z kartki.
const ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';
export const tempPassword = () => Array.from({ length: 3 },
  () => Array.from({ length: 4 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('')).join('-');
