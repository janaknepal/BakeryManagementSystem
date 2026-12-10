/**
 * Thin fetch wrapper: JSON in/out, consistent errors.
 * The session lives in an HttpOnly cookie set by the server - this code never sees or stores it.
 * State-changing requests carry X-Requested-With, which the server requires as CSRF protection.
 */

export class ApiError extends Error {
  status: number;
  code: string;
  details?: unknown;
  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
  /** Field-level validation messages, keyed by field path. */
  get fieldErrors(): Record<string, string> {
    if (this.code !== 'VALIDATION_ERROR' || !Array.isArray(this.details)) return {};
    return Object.fromEntries((this.details as { path: string; message: string }[]).map((d) => [d.path, d.message]));
  }
}

const BASE = import.meta.env.VITE_API_BASE ?? '/api';

let onSessionExpired: (() => void) | null = null;
export const setSessionExpiredHandler = (fn: () => void) => {
  onSessionExpired = fn;
};

type Query = Record<string, string | number | boolean | undefined | null>;

export function qs(params?: Query): string {
  if (!params) return '';
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : '';
}

export async function request<T>(method: string, path: string, opts: { body?: unknown; query?: Query; headers?: Record<string, string>; auth?: boolean } = {}): Promise<T> {
  const headers: Record<string, string> = { ...(opts.headers ?? {}) };
  if (opts.body !== undefined) headers['content-type'] = 'application/json';
  if (method !== 'GET') headers['x-requested-with'] = 'XMLHttpRequest';

  let res: Response;
  try {
    res = await fetch(`${BASE}${path}${qs(opts.query)}`, {
      method,
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      credentials: 'include',
      cache: 'no-store',
    });
  } catch {
    throw new ApiError(0, 'NETWORK', 'Cannot reach the server. Check the internet connection and try again.');
  }
  const text = await res.text();
  let data: any = undefined;
  try {
    data = text ? JSON.parse(text) : undefined;
  } catch {
    data = undefined;
  }
  if (!res.ok) {
    const err = data?.error ?? {};
    const e = new ApiError(res.status, err.code ?? 'HTTP_ERROR', err.message ?? `Request failed (${res.status}).`, err.details);
    if (res.status === 401 && opts.auth !== false && ['SESSION_EXPIRED', 'UNAUTHORIZED'].includes(e.code)) {
      onSessionExpired?.();
    }
    throw e;
  }
  return data as T;
}

export const api = {
  get: <T>(path: string, query?: Query) => request<T>('GET', path, { query }),
  post: <T>(path: string, body?: unknown, extra?: { headers?: Record<string, string>; auth?: boolean }) => request<T>('POST', path, { body: body ?? {}, ...extra }),
  patch: <T>(path: string, body: unknown) => request<T>('PATCH', path, { body }),
};

/** A new random id for idempotent POS submissions. */
export const newClientRef = () => `pos-${crypto.randomUUID()}`;
