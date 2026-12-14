import { useEffect, useRef, useState } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';
import { dateTime } from '../lib/format';
import type { Notification } from '../lib/types';
import { Badge, Button, ErrorBox, TextField } from './ui';
import { Modal, useToast } from './overlays';

interface NavItem { to: string; label: string; icon: string }

const OWNER_NAV: { section: string; items: NavItem[] }[] = [
  { section: 'Overview', items: [{ to: '/', label: 'Dashboard', icon: '▦' }, { to: '/reports', label: 'Daily report', icon: '📄' }] },
  {
    section: 'Operations',
    items: [
      { to: '/pos', label: 'Point of sale', icon: '🧾' },
      { to: '/sales', label: 'Sales history', icon: '🕘' },
      { to: '/orders', label: 'Cake orders', icon: '🎂' },
      { to: '/customers', label: 'Customers', icon: '👥' },
      { to: '/expenses', label: 'Expenses', icon: '💸' },
    ],
  },
  {
    section: 'Stock',
    items: [
      { to: '/inventory', label: 'Inventory', icon: '📦' },
      { to: '/transfers', label: 'Transfers', icon: '🚚' },
      { to: '/production', label: 'Production', icon: '🥖' },
      { to: '/ingredients', label: 'Ingredients & recipes', icon: '🧂' },
      { to: '/products', label: 'Products', icon: '🏷' },
    ],
  },
  { section: 'Admin', items: [{ to: '/admin', label: 'Settings & security', icon: '🔐' }] },
];

const CASHIER_NAV: { section: string; items: NavItem[] }[] = [
  {
    section: 'Counter',
    items: [
      { to: '/pos', label: 'Point of sale', icon: '🧾' },
      { to: '/sales', label: "Today's sales", icon: '🕘' },
      { to: '/orders', label: 'Cake orders', icon: '🎂' },
      { to: '/customers', label: 'Customers', icon: '👥' },
    ],
  },
  {
    section: 'Branch stock',
    items: [
      { to: '/inventory', label: 'Inventory', icon: '📦' },
      { to: '/transfers', label: 'Transfers', icon: '🚚' },
      { to: '/expenses', label: 'Expenses', icon: '💸' },
      { to: '/reports', label: 'Daily summary', icon: '📄' },
    ],
  },
];

export function Layout() {
  const { me, isOwner, viewOutletId, setViewOutletId, homeOutlet, logout } = useAuth();
  const [navOpen, setNavOpen] = useState(false);
  const location = useLocation();
  const nav = isOwner ? OWNER_NAV : CASHIER_NAV;
  const current = nav.flatMap((s) => s.items).find((i) => (i.to === '/' ? location.pathname === '/' : location.pathname.startsWith(i.to)));

  useEffect(() => setNavOpen(false), [location.pathname]);

  return (
    <div className={`shell ${navOpen ? 'nav-open' : ''}`}>
      <aside className="sidebar" aria-label="Main navigation">
        <div className="sidebar-brand">
          <span className="logo" aria-hidden>🥐</span>
          <span>Bakery Manager</span>
        </div>
        <nav className="nav">
          {nav.map((s) => (
            <div key={s.section}>
              <div className="nav-section">{s.section}</div>
              {s.items.map((i) => (
                <NavLink key={i.to} to={i.to} end={i.to === '/'}>
                  <span className="icon" aria-hidden>{i.icon}</span>
                  {i.label}
                </NavLink>
              ))}
            </div>
          ))}
        </nav>
        <div style={{ marginTop: 'auto', padding: 16, fontSize: 12, color: '#b9a48f' }}>
          {isOwner ? 'Owner access · both outlets' : `Signed in at ${homeOutlet?.name ?? ''}`}
        </div>
      </aside>
      <div className="scrim" onClick={() => setNavOpen(false)} />

      <div className="main">
        <header className="header">
          <button className="btn btn-ghost btn-icon menu-btn" aria-label="Open menu" onClick={() => setNavOpen(true)}>☰</button>
          <span className="header-title">{current?.label ?? ''}</span>
          <div className="grow" />
          {isOwner ? (
            <label className="row" style={{ gap: 6 }}>
              <span className="subtle hide-sm">Viewing</span>
              <select className="select" style={{ minHeight: 36, width: 'auto' }} value={viewOutletId} onChange={(e) => setViewOutletId(e.target.value)} aria-label="Outlet to view">
                <option value="">All outlets</option>
                {me?.outlets.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
              </select>
            </label>
          ) : (
            <Badge tone="brand">{homeOutlet?.name}</Badge>
          )}
          <Notifications />
          <ProfileMenu name={me?.user.fullName ?? ''} role={me?.user.role ?? ''} onLogout={logout} />
        </header>
        <main className="content" id="main">
          <Outlet />
        </main>
      </div>
    </div>
  );
}

function useClickOutside(open: boolean, close: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const h = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && close();
    const k = (e: KeyboardEvent) => e.key === 'Escape' && close();
    document.addEventListener('mousedown', h);
    document.addEventListener('keydown', k);
    return () => {
      document.removeEventListener('mousedown', h);
      document.removeEventListener('keydown', k);
    };
  }, [open, close]);
  return ref;
}

function Notifications() {
  const [open, setOpen] = useState(false);
  const qc = useQueryClient();
  const ref = useClickOutside(open, () => setOpen(false));
  const q = useQuery({ queryKey: ['notifications'], queryFn: () => api.get<{ unread: number; items: Notification[] }>('/notifications'), refetchInterval: 30_000 });
  const markRead = useMutation({ mutationFn: () => api.post('/notifications/read', {}), onSuccess: () => qc.invalidateQueries({ queryKey: ['notifications'] }) });
  const unread = q.data?.unread ?? 0;
  return (
    <div className="menu-anchor" ref={ref}>
      <button className="btn btn-ghost btn-icon" aria-label={`Notifications, ${unread} unread`} aria-expanded={open} onClick={() => setOpen((v) => !v)} style={{ position: 'relative' }}>
        🔔{unread > 0 && <span className="dot">{unread > 99 ? '99+' : unread}</span>}
      </button>
      {open && (
        <div className="menu" role="dialog" aria-label="Notifications">
          <div className="menu-header row-between">
            <b>Notifications</b>
            {unread > 0 && <button className="btn btn-ghost btn-sm" onClick={() => markRead.mutate()}>Mark all read</button>}
          </div>
          <div className="notif-list">
            {!q.data?.items.length && <p className="empty">No notifications yet.</p>}
            {q.data?.items.map((n) => (
              <div key={n.id} className={`notif ${n.readAt ? '' : 'unread'}`}>
                <div className="row-between">
                  <b>{n.title}</b>
                  {n.level !== 'INFO' && <Badge status={n.level} />}
                </div>
                <div className="muted">{n.body}</div>
                <div className="subtle">{dateTime(n.createdAt)}</div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function ProfileMenu({ name, role, onLogout }: { name: string; role: string; onLogout: () => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const [changing, setChanging] = useState(false);
  const ref = useClickOutside(open, () => setOpen(false));
  const navigate = useNavigate();
  const initials = name.split(' ').map((p) => p[0]).slice(0, 2).join('').toUpperCase();
  return (
    <div className="menu-anchor" ref={ref}>
      <button className="btn btn-ghost" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <span style={{ width: 30, height: 30, borderRadius: 15, background: 'var(--brand-soft)', color: 'var(--brand)', display: 'grid', placeItems: 'center', fontWeight: 700 }}>{initials}</span>
        <span className="hide-sm">{name}</span>
      </button>
      {open && (
        <div className="menu" role="menu">
          <div className="menu-header">
            <div style={{ fontWeight: 650 }}>{name}</div>
            <div className="subtle">{role === 'OWNER' ? 'Owner' : 'Cashier'}</div>
          </div>
          <button role="menuitem" onClick={() => { setOpen(false); setChanging(true); }}>Change password</button>
          <button role="menuitem" onClick={() => { setOpen(false); navigate('/sessions'); }}>Active sessions</button>
          <button role="menuitem" onClick={async () => { setOpen(false); await onLogout(); navigate('/login', { replace: true }); }}>Sign out</button>
        </div>
      )}
      {changing && <ChangePasswordModal onClose={() => setChanging(false)} />}
    </div>
  );
}

const strong = (p: string) => p.length >= 10 && /[A-Za-z]/.test(p) && /\d/.test(p);

export function ChangePasswordModal({ onClose }: { onClose: () => void }) {
  const toast = useToast();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const m = useMutation({
    mutationFn: () => api.post('/auth/password', { currentPassword: current, newPassword: next }),
    onSuccess: () => {
      toast('Password changed. Your other sessions were signed out.', 'success');
      onClose();
    },
  });
  const invalid = !current || !strong(next) || next !== again;
  return (
    <Modal title="Change password" onClose={onClose} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" type="submit" form="pw-form" disabled={invalid} loading={m.isPending}>Change password</Button></>}>
      <form id="pw-form" className="stack" onSubmit={(e) => { e.preventDefault(); if (!invalid) m.mutate(); }}>
        {m.error ? <ErrorBox error={m.error} /> : null}
        <TextField label="Current password" type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} autoFocus />
        <TextField label="New password" type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} hint="At least 10 characters with letters and numbers" error={next && !strong(next) ? 'Use at least 10 characters with letters and numbers' : undefined} />
        <TextField label="Repeat new password" type="password" autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} error={again && again !== next ? 'Does not match' : undefined} />
      </form>
    </Modal>
  );
}
