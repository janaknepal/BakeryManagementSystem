import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api, request, setSessionExpiredHandler } from './api';
import type { Me, Outlet } from './types';

interface AuthState {
  me: Me | null;
  loading: boolean;
  /** Message shown on the login page after an automatic sign-out. */
  notice: string | null;
  isOwner: boolean;
  /** Owner: outlet being viewed ('' = all outlets). Cashier: always their outlet. */
  viewOutletId: string;
  setViewOutletId: (id: string) => void;
  /** The cashier's outlet (or the main outlet for the owner). */
  homeOutlet: Outlet | null;
  outletName: (id: string) => string;
  /** Signs in with Employee ID or username + password. The server sets the HttpOnly session cookie. */
  login: (identifier: string, password: string) => Promise<Me>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthState | null>(null);
const VIEW_KEY = 'bms.viewOutlet';

export function AuthProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const [me, setMe] = useState<Me | null>(null);
  const [loading, setLoading] = useState(true);
  const [notice, setNotice] = useState<string | null>(null);
  const [viewOutletId, setView] = useState<string>(() => localStorage.getItem(VIEW_KEY) ?? '');
  const signedIn = useRef(false);

  const reset = useCallback(
    (message: string | null) => {
      signedIn.current = false;
      setMe(null);
      qc.clear();
      setNotice(message);
    },
    [qc],
  );

  useEffect(() => {
    // Only an established session can "expire"; a 401 while signed out is just "not signed in".
    setSessionExpiredHandler(() => {
      if (signedIn.current) reset('Your session ended. Please sign in again.');
    });
    // The cookie is HttpOnly, so the only way to know whether we are signed in is to ask.
    request<Me>('GET', '/auth/me', { auth: false })
      .then((m) => {
        signedIn.current = true;
        setMe(m);
      })
      .catch(() => setMe(null))
      .finally(() => setLoading(false));
  }, [reset]);

  const login = useCallback(
    async (identifier: string, password: string) => {
      await request('POST', '/auth/login', { body: { identifier, password }, auth: false });
      const m = await api.get<Me>('/auth/me');
      qc.clear(); // nothing cached from a previous user survives
      signedIn.current = true;
      setNotice(null);
      setMe(m);
      return m;
    },
    [qc],
  );

  const logout = useCallback(async () => {
    try {
      await api.post('/auth/logout');
    } catch {
      /* already gone */
    }
    reset(null);
  }, [reset]);

  const value = useMemo<AuthState>(() => {
    const isOwner = me?.user.role === 'OWNER';
    const outlets = me?.outlets ?? [];
    const homeOutlet = isOwner ? (outlets.find((o) => o.type === 'MAIN') ?? outlets[0] ?? null) : (outlets[0] ?? null);
    const validView = isOwner ? (outlets.some((o) => o.id === viewOutletId) ? viewOutletId : '') : (homeOutlet?.id ?? '');
    return {
      me,
      loading,
      notice,
      isOwner,
      viewOutletId: validView,
      setViewOutletId: (id: string) => {
        localStorage.setItem(VIEW_KEY, id);
        setView(id);
      },
      homeOutlet,
      outletName: (id: string) => outlets.find((o) => o.id === id)?.name ?? '—',
      login,
      logout,
    };
  }, [me, loading, notice, viewOutletId, login, logout]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth outside AuthProvider');
  return ctx;
}
