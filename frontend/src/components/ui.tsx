import { useId, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes } from 'react';
import { statusTone, titleCase } from '../lib/format';
import { ApiError } from '../lib/api';

/* --------------------------------------------------------------- Button */

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: 'primary' | 'danger' | 'ghost' | 'default';
  size?: 'sm' | 'md' | 'lg';
  block?: boolean;
  loading?: boolean;
};

export function Button({ variant = 'default', size = 'md', block, loading, className = '', children, disabled, ...rest }: ButtonProps) {
  const cls = ['btn', variant !== 'default' && `btn-${variant}`, size !== 'md' && `btn-${size}`, block && 'btn-block', className].filter(Boolean).join(' ');
  return (
    <button className={cls} disabled={disabled || loading} aria-busy={loading || undefined} {...rest}>
      {loading && <span className="spinner" style={{ width: 14, height: 14 }} aria-hidden />}
      {children}
    </button>
  );
}

/* --------------------------------------------------------------- Form fields */

interface FieldProps {
  /** Visible label. Omit only when the control carries an aria-label (e.g. a repeated row). */
  label?: string;
  hint?: ReactNode;
  error?: string;
  children: (id: string) => ReactNode;
}

export function Field({ label, hint, error, children }: FieldProps) {
  const id = useId();
  return (
    <div className="field">
      {label && <label htmlFor={id}>{label}</label>}
      {children(id)}
      {error ? <span className="error" role="alert">{error}</span> : hint ? <span className="hint">{hint}</span> : null}
    </div>
  );
}

type InputProps = InputHTMLAttributes<HTMLInputElement> & { label?: string; hint?: ReactNode; error?: string };
export function TextField({ label, hint, error, ...rest }: InputProps) {
  return <Field label={label} hint={hint} error={error}>{(id) => <input id={id} className="input" aria-invalid={!!error || undefined} {...rest} />}</Field>;
}

type SelectProps = SelectHTMLAttributes<HTMLSelectElement> & { label?: string; hint?: ReactNode; error?: string; options: { value: string; label: string }[]; placeholder?: string };
export function SelectField({ label, hint, error, options, placeholder, ...rest }: SelectProps) {
  return (
    <Field label={label} hint={hint} error={error}>
      {(id) => (
        <select id={id} className="select" aria-invalid={!!error || undefined} {...rest}>
          {placeholder !== undefined && <option value="">{placeholder}</option>}
          {options.map((o) => (
            <option key={o.value} value={o.value}>{o.label}</option>
          ))}
        </select>
      )}
    </Field>
  );
}

type TextareaProps = TextareaHTMLAttributes<HTMLTextAreaElement> & { label?: string; hint?: ReactNode; error?: string };
export function TextAreaField({ label, hint, error, ...rest }: TextareaProps) {
  return <Field label={label} hint={hint} error={error}>{(id) => <textarea id={id} className="textarea" {...rest} />}</Field>;
}

export function SearchInput({ value, onChange, placeholder = 'Search…', autoFocus }: { value: string; onChange: (v: string) => void; placeholder?: string; autoFocus?: boolean }) {
  return (
    <div className="search">
      <input className="input" type="search" value={value} placeholder={placeholder} aria-label={placeholder} autoFocus={autoFocus} onChange={(e) => onChange(e.target.value)} />
    </div>
  );
}

export function Segmented<T extends string>({ value, onChange, options, label }: { value: T; onChange: (v: T) => void; options: { value: T; label: string }[]; label: string }) {
  return (
    <div className="seg" role="group" aria-label={label}>
      {options.map((o) => (
        <button key={o.value} type="button" aria-pressed={value === o.value} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

/* --------------------------------------------------------------- Display */

export function Badge({ status, children, tone }: { status?: string; children?: ReactNode; tone?: string }) {
  const t = tone ?? (status ? statusTone[status] : '');
  return <span className={`badge ${t ? `badge-${t}` : ''}`}>{children ?? (status ? titleCase(status) : '')}</span>;
}

export function Card({ title, actions, children, flush, className = '' }: { title?: ReactNode; actions?: ReactNode; children: ReactNode; flush?: boolean; className?: string }) {
  return (
    <section className={`card ${className}`}>
      {(title || actions) && (
        <div className="card-head">
          {typeof title === 'string' ? <h2>{title}</h2> : title}
          {actions && <div className="toolbar">{actions}</div>}
        </div>
      )}
      <div className={`card-body ${flush ? 'flush' : ''}`}>{children}</div>
    </section>
  );
}

export function StatCard({ label, value, sub, accent }: { label: string; value: ReactNode; sub?: ReactNode; accent?: boolean }) {
  return (
    <div className={`card stat ${accent ? 'accent' : ''}`}>
      <span className="stat-label">{label}</span>
      <span className="stat-value">{value}</span>
      {sub && <span className="stat-sub">{sub}</span>}
    </div>
  );
}

export function PageHeader({ title, subtitle, actions }: { title: string; subtitle?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="page-head">
      <div>
        <h1>{title}</h1>
        {subtitle && <p className="muted">{subtitle}</p>}
      </div>
      {actions && <div className="toolbar">{actions}</div>}
    </div>
  );
}

export const Spinner = ({ label = 'Loading' }: { label?: string }) => (
  <div className="center" role="status">
    <span className="spinner" aria-hidden />
    <span className="sr-only">{label}</span>
  </div>
);

export const EmptyState = ({ icon = '🍞', title, children }: { icon?: string; title: string; children?: ReactNode }) => (
  <div className="empty">
    <div className="big" aria-hidden>{icon}</div>
    <div style={{ fontWeight: 600, color: 'var(--text-2)' }}>{title}</div>
    {children && <div style={{ marginTop: 6 }}>{children}</div>}
  </div>
);

export function ErrorBox({ error, retry }: { error: unknown; retry?: () => void }) {
  const msg = error instanceof ApiError || error instanceof Error ? error.message : 'Something went wrong.';
  return (
    <div className="alert alert-critical" role="alert">
      <span aria-hidden>⚠</span>
      <div className="grow">{msg}</div>
      {retry && <Button size="sm" onClick={retry}>Try again</Button>}
    </div>
  );
}

export const errorMessage = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong.');
