import crypto from 'node:crypto';

/**
 * Generates a cryptographically secure URL-safe link token (16 bytes -> 22 chars).
 */
export function generateLinkToken(): string {
  return crypto.randomBytes(12).toString('base64url');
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
