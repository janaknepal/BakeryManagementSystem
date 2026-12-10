import { useState, type FormEvent, type KeyboardEvent } from 'react';
import { Navigate, useNavigate } from 'react-router-dom';
import { ApiError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { Button, Field, TextField } from '../components/ui';

/** Messages for the sign-in failures the server can report. Anything else uses the server's own text. */
function loginErrorMessage(err: unknown): string {
  if (!(err instanceof ApiError)) return 'Sign-in failed. Please try again.';
  switch (err.code) {
    case 'INVALID_CREDENTIALS':
      return 'Invalid Employee ID/username or password.';
    case 'RATE_LIMITED':
      return 'Too many attempts. Wait a minute and try again.';
    case 'NETWORK':
      return 'Cannot reach the server. Check the connection and try again.';
    default:
      return err.message;
  }
}

export function LoginPage() {
  const { me, login, notice } = useAuth();
  const navigate = useNavigate();
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [capsLock, setCapsLock] = useState(false);
  const [touched, setTouched] = useState({ identifier: false, password: false });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (me) return <Navigate to={me.user.role === 'OWNER' ? '/' : '/pos'} replace />;

  const idError = touched.identifier && !identifier.trim() ? 'Enter your Employee ID or username.' : undefined;
  const pwError = touched.password && !password ? 'Enter your password.' : undefined;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setTouched({ identifier: true, password: true });
    if (!identifier.trim() || !password) return;
    setBusy(true);
    setError(null);
    try {
      const m = await login(identifier.trim(), password);
      navigate(m.user.role === 'OWNER' ? '/' : '/pos', { replace: true });
    } catch (err) {
      setError(loginErrorMessage(err));
      setPassword('');
      setTouched((t) => ({ ...t, password: false }));
    } finally {
      setBusy(false);
    }
  };

  const trackCaps = (e: KeyboardEvent<HTMLInputElement>) => setCapsLock(e.getModifierState?.('CapsLock') ?? false);

  return (
    <main className="auth-page">
      <div className="card auth-card stack-lg">
        <div className="auth-brand">
          <div className="auth-logo" aria-hidden>🥐</div>
          <h1>Bakery Manager</h1>
          <p className="muted">Sign in to continue</p>
        </div>
        {notice && !error && <div className="alert alert-info" role="status">{notice}</div>}
        {error && <div className="alert alert-critical" role="alert">{error}</div>}
        <form className="stack" onSubmit={submit} noValidate aria-busy={busy}>
          <TextField
            label="Employee ID or username"
            name="identifier"
            autoComplete="username"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            value={identifier}
            onChange={(e) => setIdentifier(e.target.value)}
            onBlur={() => setTouched((t) => ({ ...t, identifier: true }))}
            placeholder="e.g. EMP002"
            maxLength={50}
            error={idError}
            disabled={busy}
            autoFocus
          />
          <Field label="Password" error={pwError} hint={capsLock ? <span className="caps-hint">Caps Lock is on</span> : undefined}>
            {(id) => (
              <div className="password-wrap">
                <input
                  id={id}
                  className="input"
                  name="password"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  onBlur={() => setTouched((t) => ({ ...t, password: true }))}
                  onKeyUp={trackCaps}
                  onKeyDown={trackCaps}
                  maxLength={200}
                  aria-invalid={!!pwError || undefined}
                  disabled={busy}
                />
                <button
                  type="button"
                  className="password-toggle"
                  onClick={() => setShowPassword((v) => !v)}
                  aria-pressed={showPassword}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  aria-controls={id}
                >
                  {showPassword ? 'Hide' : 'Show'}
                </button>
              </div>
            )}
          </Field>
          <Button variant="primary" size="lg" type="submit" loading={busy} block>{busy ? 'Signing in…' : 'Sign in'}</Button>
        </form>
        <p className="subtle auth-foot">Forgot your password? Ask the owner to reset it.</p>
      </div>
    </main>
  );
}
