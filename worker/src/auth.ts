import { argon2id } from '@noble/hashes/argon2.js';
import * as OTPAuth from 'otpauth';
import { b64, fromB64, randomBytes, safeEqual } from './util.ts';

// OWASP's minimum Argon2id setting: 19 MiB of memory, 2 passes.
const ARGON = { m: 19456, t: 2, p: 1 } as const;

export function hashPassword(password: string): string {
  const salt = randomBytes(16);
  const hash = argon2id(password.normalize('NFKC'), salt, { ...ARGON, dkLen: 32 });
  return `$argon2id$v=19$m=${ARGON.m},t=${ARGON.t},p=${ARGON.p}$${b64(salt)}$${b64(hash)}`;
}

export function verifyPassword(password: string, encoded: string): boolean {
  const m = /^\$argon2id\$v=19\$m=(\d+),t=(\d+),p=(\d+)\$([^$]+)\$([^$]+)$/.exec(encoded);
  if (!m) return false;
  const want = fromB64(m[5]!);
  const got = argon2id(password.normalize('NFKC'), fromB64(m[4]!), {
    m: Number(m[1]),
    t: Number(m[2]),
    p: Number(m[3]),
    dkLen: want.length,
  });
  return safeEqual(got, want);
}

const TOTP_PERIOD = 30;

function totp(secret: string): OTPAuth.TOTP {
  return new OTPAuth.TOTP({
    issuer: 'Radar Prism',
    label: 'admin',
    secret: OTPAuth.Secret.fromBase32(secret),
    algorithm: 'SHA1',
    digits: 6,
    period: TOTP_PERIOD,
  });
}

export function newTotpSecret(): string {
  return new OTPAuth.Secret({ size: 20 }).base32;
}

export function totpUri(secret: string): string {
  return totp(secret).toString();
}

/**
 * Checks a 6-digit code against the current time step and its two neighbours.
 * Returns the time step the code belongs to, or null. Codes from a step at or
 * before `usedStep` are refused, so a code cannot be replayed.
 */
export function checkTotp(secret: string, code: string, usedStep: number): number | null {
  if (!/^\d{6}$/.test(code)) return null;
  const now = Date.now();
  const delta = totp(secret).validate({ token: code, timestamp: now, window: 1, afterCounter: usedStep });
  return delta === null ? null : Math.floor(now / 1000 / TOTP_PERIOD) + delta;
}

async function sealKey(appSecret: string): Promise<CryptoKey> {
  let raw: Uint8Array<ArrayBuffer>;
  try {
    raw = fromB64(appSecret);
  } catch {
    raw = new Uint8Array(0);
  }
  if (raw.length !== 32) throw new Error('APP_SECRET must be 32 random bytes, base64 encoded');
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

/** Encrypts a value with APP_SECRET, so the database alone does not reveal it. */
export async function seal(plain: string, appSecret: string): Promise<string> {
  const iv = randomBytes(12);
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await sealKey(appSecret), new TextEncoder().encode(plain));
  return `${b64(iv)}.${b64(new Uint8Array(ct))}`;
}

export async function unseal(sealed: string, appSecret: string): Promise<string> {
  const [iv = '', ct = ''] = sealed.split('.');
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromB64(iv) }, await sealKey(appSecret), fromB64(ct));
  return new TextDecoder().decode(plain);
}

// Crockford base32: 32 symbols with no I, L, O or U, so 16 characters carry 80 bits.
const RECOVERY_SYMBOLS = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/** A one-time code that stands in for the authenticator app, as XXXX-XXXX-XXXX-XXXX. */
export function newRecoveryCode(): string {
  let s = '';
  for (const b of randomBytes(16)) s += RECOVERY_SYMBOLS[b & 31];
  return s.replace(/(.{4})(?=.)/g, '$1-');
}

/** Canonical form of a typed recovery code: look-alike letters map to their digits. */
export function normalizeRecovery(code: string): string {
  return code
    .toUpperCase()
    .replace(/[^0-9A-Z]/g, '')
    .replaceAll('O', '0')
    .replace(/[IL]/g, '1');
}
