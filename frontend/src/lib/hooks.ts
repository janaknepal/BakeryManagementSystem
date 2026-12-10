import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useAuth } from './auth';

/** Returns `value` after it has stopped changing for `ms` milliseconds. */
export function useDebounced<T>(value: T, ms = 250): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

/**
 * Outlet filter for list queries: the owner's selected outlet (undefined = all outlets).
 * Cashiers send nothing - the server pins them to their own outlet.
 */
export function useOutletScope(): string | undefined {
  const { isOwner, viewOutletId } = useAuth();
  return isOwner ? viewOutletId || undefined : undefined;
}

/** `?open=<id>` deep links (e.g. from the dashboard) to a detail dialog. */
export function useOpenParam(): [string | null, (id: string | null) => void] {
  const [params, setParams] = useSearchParams();
  const open = params.get('open');
  const set = (id: string | null) => {
    const next = new URLSearchParams(params);
    if (id) next.set('open', id);
    else next.delete('open');
    setParams(next, { replace: true });
  };
  return [open, set];
}
