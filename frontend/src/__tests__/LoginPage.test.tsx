import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { AuthProvider } from '../lib/auth';
import { LoginPage } from '../pages/LoginPage';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const cashierMe = {
  user: { id: 'u2', employeeId: 'EMP002', username: 'cashier1', fullName: 'Branch Cashier', role: 'CASHIER' },
  sessionId: 's1',
  outlets: [{ id: 'o2', code: 'SO1', name: 'City Branch', type: 'SECONDARY' }],
};

type Handler = (url: string, init: RequestInit) => Response | Promise<Response>;
let handler: Handler;
const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => Promise.resolve(handler(String(input), init ?? {})));

function renderLogin() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={['/login']}>
        <AuthProvider>
          <Routes>
            <Route path="/login" element={<LoginPage />} />
            <Route path="/pos" element={<div>POS screen</div>} />
            <Route path="/" element={<div>Owner dashboard</div>} />
          </Routes>
        </AuthProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const loginCalls = () => fetchMock.mock.calls.filter(([u]) => String(u).endsWith('/auth/login'));

beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock);
  fetchMock.mockClear();
  handler = (url) => (url.endsWith('/auth/me') ? json(401, { error: { code: 'UNAUTHORIZED', message: 'Sign in required.' } }) : json(500, {}));
});
afterEach(() => {
  cleanup();
  sessionStorage.clear();
  vi.unstubAllGlobals();
});

describe('LoginPage', () => {
  it('shows the brand, both fields and validation messages without calling the server', async () => {
    renderLogin();
    expect(await screen.findByRole('heading', { name: 'Bakery Manager' })).toBeInTheDocument();
    expect(screen.getByLabelText('Employee ID or username')).toBeInTheDocument();
    expect(screen.getByLabelText('Password')).toHaveAttribute('type', 'password');
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByText('Enter your Employee ID or username.')).toBeInTheDocument();
    expect(screen.getByText('Enter your password.')).toBeInTheDocument();
    expect(loginCalls()).toHaveLength(0);
    // a first visit while signed out is not an "expired session"
    expect(screen.queryByText(/session ended/i)).not.toBeInTheDocument();
  });

  it('show/hide toggles the password visibility', async () => {
    renderLogin();
    const pw = await screen.findByLabelText('Password');
    const toggle = screen.getByRole('button', { name: 'Show password' });
    fireEvent.click(toggle);
    expect(pw).toHaveAttribute('type', 'text');
    expect(screen.getByRole('button', { name: 'Hide password' })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByRole('button', { name: 'Hide password' }));
    expect(pw).toHaveAttribute('type', 'password');
  });

  it('shows the generic invalid-credentials message, clears the password, and sends a cookie-based request', async () => {
    handler = (url) =>
      url.endsWith('/auth/login')
        ? json(401, { error: { code: 'INVALID_CREDENTIALS', message: 'Invalid Employee ID/username or password.' } })
        : json(401, { error: { code: 'UNAUTHORIZED', message: 'Sign in required.' } });
    renderLogin();
    fireEvent.change(await screen.findByLabelText('Employee ID or username'), { target: { value: ' EMP002 ' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'wrong-pass-1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Invalid Employee ID/username or password.');
    expect(screen.getByLabelText('Password')).toHaveValue('');

    const [, init] = loginCalls()[0];
    expect(JSON.parse(String(init!.body))).toEqual({ identifier: 'EMP002', password: 'wrong-pass-1' });
    expect(init!.credentials).toBe('include');
    expect((init!.headers as Record<string, string>)['x-requested-with']).toBe('XMLHttpRequest');
    expect((init!.headers as Record<string, string>).authorization).toBeUndefined();
  });

  it('shows a loading state, then sends a cashier to the POS without storing any token', async () => {
    let release!: () => void;
    let signedIn = false;
    handler = async (url) => {
      if (url.endsWith('/auth/login')) {
        await new Promise<void>((r) => (release = r));
        signedIn = true;
        return json(200, { user: cashierMe.user, expiresAt: new Date().toISOString() });
      }
      return signedIn ? json(200, cashierMe) : json(401, { error: { code: 'UNAUTHORIZED', message: 'x' } });
    };
    renderLogin();
    fireEvent.change(await screen.findByLabelText('Employee ID or username'), { target: { value: 'EMP002' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'Cashier-pass-2026' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    await waitFor(() => expect(screen.getByRole('button', { name: /signing in/i })).toBeDisabled());
    expect(screen.getByLabelText('Employee ID or username')).toBeDisabled();
    await act(async () => release());
    expect(await screen.findByText('POS screen')).toBeInTheDocument();
    expect(Object.keys(sessionStorage)).toHaveLength(0);
    expect(Object.keys(localStorage).filter((k) => /session|token/i.test(k))).toHaveLength(0);
  });
});
