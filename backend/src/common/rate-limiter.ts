import { Injectable } from '@nestjs/common';
import { tooManyRequests } from './errors';

/**
 * Fixed-window, in-memory rate limiter for authentication endpoints.
 * Fine for a single API instance; use a shared store (e.g. Redis) if the API is scaled out.
 */
@Injectable()
export class RateLimiter {
  private readonly windows = new Map<string, { count: number; resetAt: number }>();

  /** Counts one attempt for `key`; throws 429 once more than `limit` happen within `windowMs`. */
  hit(key: string, limit: number, windowMs: number, now = Date.now()): void {
    const w = this.windows.get(key);
    if (!w || w.resetAt <= now) {
      this.windows.set(key, { count: 1, resetAt: now + windowMs });
      this.sweep(now);
      return;
    }
    w.count += 1;
    if (w.count > limit) throw tooManyRequests();
  }

  reset(): void {
    this.windows.clear();
  }

  private sweep(now: number) {
    if (this.windows.size < 5000) return;
    for (const [k, w] of this.windows) if (w.resetAt <= now) this.windows.delete(k);
  }
}
