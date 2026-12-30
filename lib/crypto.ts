import crypto from 'node:crypto';

const TOKEN_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';

/**
 * Generates a short, cryptographically random, alphanumeric-only token (6 chars).
 * No hyphens or underscores so links always stay blue/clickable in WhatsApp, SMS, and YouTube.
 */
export function generateLinkToken(): string {
  let out = '';
  for (let i = 0; i < 6; i += 1) {
    out += TOKEN_ALPHABET[crypto.randomInt(0, TOKEN_ALPHABET.length)];
  }
  return out;
}

/**
 * Hashes a 5-digit password with a random per-link salt using scrypt.
 */
export function hashPassword(password: string): { hash: string; salt: string } {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 32);
  return {
    hash: derived.toString('hex'),
    salt,
  };
}

/**
 * Constant-time password verification to prevent timing attacks.
 */
export function verifyPassword(
  candidate: string,
  expectedHashHex: string,
  saltHex: string
): boolean {
  const derived = crypto.scryptSync(candidate, saltHex, 32);
  const expected = Buffer.from(expectedHashHex, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

/**
 * Constant-time string comparison for webhook/cron secrets.
 */
export function safeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}
