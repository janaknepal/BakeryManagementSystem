import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import argon2 from 'argon2';

/** 256-bit cryptographically secure random token, URL-safe. */
export const newToken = (bytes = 32) => randomBytes(bytes).toString('base64url');

/** Tokens are stored only as SHA-256 hashes (they are already high-entropy). */
export const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

export function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

/** argon2id with OWASP-recommended parameters (19 MiB, t=2). */
export const hashSecret = (secret: string) =>
  argon2.hash(secret, { type: argon2.argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 });

export const verifySecret = async (hash: string, secret: string) => {
  try {
    return await argon2.verify(hash, secret);
  } catch {
    return false;
  }
};

/** Used to spend comparable time when the username does not exist (no user enumeration by timing). */
let dummyHash: Promise<string> | undefined;
export const dummyVerify = async (secret: string) => {
  dummyHash ??= hashSecret('dummy-password-for-timing');
  await verifySecret(await dummyHash, secret);
  return false;
};
