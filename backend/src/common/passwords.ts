import { z } from 'zod';
import { timingSafeEqual } from 'node:crypto';
import { hashSecret, verifySecret } from './crypto';

/**
 * How account passwords are stored.
 *
 * - `argon2` (default, and the only mode allowed in production): argon2id hashes.
 * - `dev-plaintext` (AUTH_DEV_PLAINTEXT=true, isolated local development only): new passwords are
 *   stored as readable text, marked with the `plain:` prefix. The server refuses to start in this
 *   mode when NODE_ENV=production (see config.ts).
 *
 * Verification follows the stored value, not the mode: argon2 hashes are always checked with argon2,
 * so switching modes never locks anyone out. A `plain:` value is accepted ONLY in dev-plaintext mode;
 * in normal mode such an account cannot sign in until the owner resets its password.
 */
export type PasswordMode = 'argon2' | 'dev-plaintext';

const PLAIN = 'plain:';

export class Passwords {
  constructor(readonly mode: PasswordMode = 'argon2') {}

  encode(password: string): Promise<string> {
    return this.mode === 'dev-plaintext' ? Promise.resolve(PLAIN + password) : hashSecret(password);
  }

  async verify(stored: string, password: string): Promise<boolean> {
    if (stored.startsWith('$argon2')) return verifySecret(stored, password);
    if (stored.startsWith(PLAIN) && this.mode === 'dev-plaintext') {
      const a = Buffer.from(stored.slice(PLAIN.length));
      const b = Buffer.from(password);
      return a.length === b.length && timingSafeEqual(a, b);
    }
    return false;
  }

  static isPlain(stored: string | null | undefined): boolean {
    return !!stored && stored.startsWith(PLAIN);
  }
}

export const PASSWORDS = Symbol('PASSWORDS');

export const passwordsFor = (config: { authDevPlaintext: boolean }) => new Passwords(config.authDevPlaintext ? 'dev-plaintext' : 'argon2');

/** Rule for every password a person chooses (admin reset, self-service change, seed). */
export const zNewPassword = z
  .string()
  .min(10, 'Use at least 10 characters')
  .max(200)
  .refine((p) => /[A-Za-z]/.test(p) && /\d/.test(p), 'Use letters and numbers');
