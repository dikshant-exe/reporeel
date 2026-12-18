import { randomBytes, scrypt, timingSafeEqual, createHash } from 'node:crypto';
import { promisify } from 'node:util';

const scryptAsync = promisify(scrypt) as (pw: string, salt: Buffer, len: number, opts: { N: number; r: number; p: number; maxmem: number }) => Promise<Buffer>;
const PARAMS = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

/** Passwords are never stored. Only a salted scrypt hash is, in the form scrypt$N$r$p$salt$hash. */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scryptAsync(password.normalize('NFKC'), salt, 32, PARAMS);
  return `scrypt$${PARAMS.N}$${PARAMS.r}$${PARAMS.p}$${salt.toString('base64')}$${key.toString('base64')}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [kind, n, r, p, salt, hash] = stored.split('$');
  if (kind !== 'scrypt' || !salt || !hash) return false;
  const expected = Buffer.from(hash, 'base64');
  const key = await scryptAsync(password.normalize('NFKC'), Buffer.from(salt, 'base64'), expected.length, { N: Number(n), r: Number(r), p: Number(p), maxmem: PARAMS.maxmem });
  return key.length === expected.length && timingSafeEqual(key, expected);
}

/** A real hash to compare against when the email is unknown, so "no such account" takes as long as "wrong password". */
export const DUMMY_HASH = await hashPassword('not-a-real-password-for-timing');

export const sessionToken = () => randomBytes(32).toString('base64url');
/** Only a hash of the session token is stored, so a copy of the database cannot be used to sign in. */
export const tokenHash = (token: string) => createHash('sha256').update(token).digest('hex');

export function checkEmail(raw: unknown): string | undefined {
  const e = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  return e.length <= 254 && /^[^\s@<>"'`,;:\\]{1,64}@[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(e) ? e : undefined;
}

export function checkPassword(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return 'Enter a password.';
  if (raw.length < 10) return 'Use at least 10 characters.';
  if (raw.length > 200) return 'That password is too long (200 characters at most).';
  if (/^(.)\1+$/.test(raw) || /^(password|123456|qwerty|letmein)/i.test(raw)) return 'That password is too easy to guess.';
  return undefined;
}
