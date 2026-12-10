import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';
import { dateTime, titleCase } from '../lib/format';
import type { Outlet } from '../lib/types';
import { Badge, Button, Card, ErrorBox, PageHeader, Segmented, SelectField, TextField } from '../components/ui';
import { DataTable } from '../components/DataTable';
import { Modal, useToast } from '../components/overlays';
import { SessionsPage } from './SessionsPage';

interface UserRow { id: string; employeeId: string; username: string; fullName: string; role: 'OWNER' | 'CASHIER'; isActive: boolean; hasPassword: boolean; lockedUntil: string | null; createdAt: string; outletIds: string[] }
interface AuditRow { id: number; action: string; entityType: string; entityId: string | null; outletId: string | null; actorName: string | null; before: unknown; after: unknown; ipAddress: string | null; createdAt: string }

type Tab = 'users' | 'outlets' | 'sessions' | 'audit';

export function AdminPage() {
  const [tab, setTab] = useState<Tab>('users');
  return (
    <div className="stack-lg">
      <PageHeader title="Settings & security" subtitle="Staff accounts, outlets, active sessions and the audit trail." />
      <Segmented
        label="Settings section"
        value={tab}
        onChange={setTab}
        options={[
          { value: 'users', label: 'Staff' },
          { value: 'outlets', label: 'Outlets' },
          { value: 'sessions', label: 'Sessions' },
          { value: 'audit', label: 'Audit log' },
        ]}
      />
      {tab === 'users' && <UsersTab />}
      {tab === 'outlets' && <OutletsTab />}
      {tab === 'sessions' && <SessionsPage embedded />}
      {tab === 'audit' && <AuditTab />}
    </div>
  );
}

/* ------------------------------------------------------------------ staff */

function UsersTab() {
  const { outletName, me } = useAuth();
  const list = useQuery({ queryKey: ['users'], queryFn: () => api.get<UserRow[]>('/users') });
  const [editing, setEditing] = useState<UserRow | 'new' | null>(null);
  return (
    <Card flush title="Staff" actions={<Button size="sm" variant="primary" onClick={() => setEditing('new')}>+ Add staff</Button>}>
      <DataTable
        rows={list.data}
        loading={list.isLoading}
        error={list.error}
        onRetry={() => list.refetch()}
        rowKey={(u) => u.id}
        columns={[
          { key: 'n', header: 'Name', render: (u) => <><b>{u.fullName}</b>{u.id === me?.user.id && <> <Badge tone="info">You</Badge></>}<br /><span className="subtle mono">{u.employeeId} · {u.username}</span></> },
          { key: 'r', header: 'Role', render: (u) => titleCase(u.role) },
          { key: 'o', header: 'Outlets', render: (u) => (u.role === 'OWNER' ? 'All' : u.outletIds.map(outletName).join(', ') || '—'), hideOnMobile: true },
          {
            key: 's',
            header: 'Status',
            render: (u) =>
              !u.isActive ? <Badge tone="">Inactive</Badge>
              : !u.hasPassword ? <Badge tone="warning">No password set</Badge>
              : u.lockedUntil && new Date(u.lockedUntil) > new Date() ? <Badge tone="warning">Locked</Badge>
              : <Badge tone="good">Active</Badge>,
          },
          { key: 'x', header: '', render: (u) => <div className="row" style={{ justifyContent: 'flex-end' }}><Button size="sm" variant="ghost" onClick={() => setEditing(u)}>Edit</Button></div> },
        ]}
      />
      {editing && <UserForm user={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
    </Card>
  );
}

const EMPLOYEE_ID_RE = /^[A-Z0-9-]{3,20}$/;
const strong = (p: string) => p.length >= 10 && /[A-Za-z]/.test(p) && /\d/.test(p);

function UserForm({ user, onClose }: { user: UserRow | null; onClose: () => void }) {
  const { me } = useAuth();
  const qc = useQueryClient();
  const toast = useToast();
  const outlets = me?.outlets ?? [];
  const [f, setF] = useState({
    employeeId: user?.employeeId ?? '',
    username: user?.username ?? '',
    fullName: user?.fullName ?? '',
    role: user?.role ?? 'CASHIER',
    password: '',
    confirm: '',
    outletIds: user?.outletIds ?? (outlets.find((o) => o.type === 'SECONDARY') ? [outlets.find((o) => o.type === 'SECONDARY')!.id] : []),
    isActive: user?.isActive ?? true,
  });
  const save = useMutation({
    mutationFn: () =>
      user
        ? api.patch(`/users/${user.id}`, {
            employeeId: f.employeeId !== user.employeeId ? f.employeeId : undefined,
            fullName: f.fullName,
            isActive: f.isActive,
            outletIds: f.role === 'CASHIER' ? f.outletIds : undefined,
          })
        : api.post('/users', {
            employeeId: f.employeeId || undefined,
            username: f.username,
            fullName: f.fullName,
            role: f.role,
            password: f.password,
            outletIds: f.role === 'CASHIER' ? f.outletIds : [],
          }),
    onSuccess: () => {
      toast(user ? 'Saved – any changes to access take effect immediately' : 'Staff member added. Give them their Employee ID and password.', 'success');
      void qc.invalidateQueries({ queryKey: ['users'] });
      onClose();
    },
  });
  const pw = useMutation({
    mutationFn: () => api.post(`/users/${user!.id}/password`, { password: f.password }),
    onSuccess: () => {
      toast(user!.id === me?.user.id ? 'Password changed. Your other sessions were signed out.' : 'Password set. They were signed out everywhere and can sign in with the new password.', 'success');
      setF({ ...f, password: '', confirm: '' });
      void qc.invalidateQueries({ queryKey: ['users'] });
    },
  });
  const pwOk = strong(f.password);
  const pwMatch = f.password === f.confirm;
  const idOk = !f.employeeId || EMPLOYEE_ID_RE.test(f.employeeId);
  const invalid = !f.fullName || !idOk || (!user && (!f.username || !pwOk || !pwMatch)) || (f.role === 'CASHIER' && f.outletIds.length === 0);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!invalid) save.mutate();
  };
  const passwordFields = (
    <>
      <TextField
        label={user ? 'New password' : 'Password'}
        type="password"
        autoComplete="new-password"
        value={f.password}
        onChange={(e) => setF({ ...f, password: e.target.value })}
        hint="At least 10 characters with letters and numbers"
        error={f.password && !pwOk ? 'Too weak' : undefined}
      />
      <TextField
        label="Repeat password"
        type="password"
        autoComplete="new-password"
        value={f.confirm}
        onChange={(e) => setF({ ...f, confirm: e.target.value })}
        error={f.confirm && !pwMatch ? 'Passwords do not match' : undefined}
      />
    </>
  );
  return (
    <Modal title={user ? `Edit ${user.fullName}` : 'Add staff'} onClose={onClose} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" type="submit" form="user-form" disabled={invalid} loading={save.isPending}>Save</Button></>}>
      <form id="user-form" className="stack" onSubmit={submit}>
        {save.error && <ErrorBox error={save.error} />}
        <div className="form-grid">
          <TextField label="Full name" value={f.fullName} onChange={(e) => setF({ ...f, fullName: e.target.value })} maxLength={120} autoFocus />
          <TextField
            label="Employee ID"
            value={f.employeeId}
            onChange={(e) => setF({ ...f, employeeId: e.target.value.toUpperCase().replace(/\s/g, '') })}
            maxLength={20}
            placeholder={user ? undefined : 'Leave blank for next number'}
            hint={user ? 'Used to sign in' : 'Used to sign in, e.g. EMP003'}
            error={!idOk ? '3–20 letters, digits or dashes' : undefined}
          />
          <TextField label="Username" value={f.username} disabled={!!user} onChange={(e) => setF({ ...f, username: e.target.value.toLowerCase() })} maxLength={50} hint="Can also be used to sign in" />
          <SelectField label="Role" value={f.role} disabled={!!user} onChange={(e) => setF({ ...f, role: e.target.value as UserRow['role'] })} options={[{ value: 'CASHIER', label: 'Cashier' }, { value: 'OWNER', label: 'Owner' }]} />
        </div>
        {f.role === 'CASHIER' && (
          <fieldset className="stack" style={{ border: 0, padding: 0, gap: 4 }}>
            <legend className="subtle">Works at</legend>
            {outlets.map((o) => (
              <label key={o.id} className="row" style={{ gap: 6 }}>
                <input type="checkbox" checked={f.outletIds.includes(o.id)} onChange={(e) => setF({ ...f, outletIds: e.target.checked ? [...f.outletIds, o.id] : f.outletIds.filter((x) => x !== o.id) })} /> {o.name}
              </label>
            ))}
          </fieldset>
        )}
        {user && <label className="row" style={{ gap: 6 }}><input type="checkbox" checked={f.isActive} disabled={user.id === me?.user.id} onChange={(e) => setF({ ...f, isActive: e.target.checked })} /> Active (unticking signs them out everywhere)</label>}
        {!user && <div className="form-grid">{passwordFields}</div>}
        {user && (
          <fieldset className="stack" style={{ border: 0, padding: 0 }}>
            <legend className="subtle">{user.hasPassword ? 'Reset password' : 'Set a password – this account cannot sign in until it has one'}</legend>
            <div className="form-grid">{passwordFields}</div>
            <div><Button disabled={!pwOk || !pwMatch} loading={pw.isPending} onClick={() => pw.mutate()}>{user.hasPassword ? 'Change password' : 'Set password'}</Button></div>
          </fieldset>
        )}
        {pw.error && <ErrorBox error={pw.error} />}
      </form>
    </Modal>
  );
}

/* ------------------------------------------------------------------ outlets */

function OutletsTab() {
  const qc = useQueryClient();
  const list = useQuery({ queryKey: ['outlets'], queryFn: () => api.get<Outlet[]>('/outlets') });
  const [editing, setEditing] = useState<Outlet | 'new' | null>(null);
  const [f, setF] = useState({ code: '', name: '', type: 'SECONDARY', address: '', phone: '', isActive: true });
  const open = (o: Outlet | 'new') => {
    setEditing(o);
    setF(o === 'new' ? { code: '', name: '', type: 'SECONDARY', address: '', phone: '', isActive: true } : { code: o.code, name: o.name, type: o.type, address: o.address ?? '', phone: o.phone ?? '', isActive: o.isActive ?? true });
  };
  const save = useMutation({
    mutationFn: () =>
      editing === 'new'
        ? api.post('/outlets', { code: f.code, name: f.name, type: f.type, address: f.address || undefined, phone: f.phone || undefined })
        : api.patch(`/outlets/${(editing as Outlet).id}`, { name: f.name, address: f.address || undefined, phone: f.phone || undefined, isActive: f.isActive }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['outlets'] });
      void qc.invalidateQueries({ queryKey: ['me'] });
      setEditing(null);
    },
  });
  return (
    <Card flush title="Outlets" actions={<Button size="sm" variant="primary" onClick={() => open('new')}>+ Add outlet</Button>}>
      <DataTable
        rows={list.data}
        loading={list.isLoading}
        error={list.error}
        onRetry={() => list.refetch()}
        rowKey={(o) => o.id}
        onRowClick={open}
        columns={[
          { key: 'c', header: 'Code', render: (o) => <span className="mono">{o.code}</span> },
          { key: 'n', header: 'Name', render: (o) => <b>{o.name}</b> },
          { key: 't', header: 'Type', render: (o) => (o.type === 'MAIN' ? 'Main (production)' : 'Branch') },
          { key: 'a', header: 'Address', render: (o) => o.address ?? '—', hideOnMobile: true },
          { key: 's', header: 'Status', render: (o) => (o.isActive === false ? <Badge tone="">Inactive</Badge> : <Badge tone="good">Active</Badge>) },
        ]}
      />
      {editing && (
        <Modal title={editing === 'new' ? 'Add outlet' : `Edit ${editing.name}`} onClose={() => setEditing(null)} footer={<><Button onClick={() => setEditing(null)}>Cancel</Button><Button variant="primary" disabled={!f.name || !f.code} loading={save.isPending} onClick={() => save.mutate()}>Save</Button></>}>
          <div className="stack">
            {save.error && <ErrorBox error={save.error} />}
            <div className="form-grid">
              <TextField label="Code" value={f.code} disabled={editing !== 'new'} onChange={(e) => setF({ ...f, code: e.target.value.toUpperCase() })} maxLength={16} hint="Used in bill numbers, e.g. SO2" />
              <TextField label="Name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} maxLength={120} />
              <SelectField label="Type" value={f.type} disabled={editing !== 'new'} onChange={(e) => setF({ ...f, type: e.target.value })} options={[{ value: 'SECONDARY', label: 'Branch' }, { value: 'MAIN', label: 'Main (production)' }]} />
              <TextField label="Phone" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} maxLength={32} />
            </div>
            <TextField label="Address (printed on receipts)" value={f.address} onChange={(e) => setF({ ...f, address: e.target.value })} maxLength={255} />
            {editing !== 'new' && <label className="row" style={{ gap: 6 }}><input type="checkbox" checked={f.isActive} onChange={(e) => setF({ ...f, isActive: e.target.checked })} /> Active</label>}
          </div>
        </Modal>
      )}
    </Card>
  );
}

/* ------------------------------------------------------------------ audit */

const ENTITY_TYPES = ['', 'sale', 'stock_adjustment', 'stock_transfer', 'production_batch', 'purchase', 'expense', 'custom_order', 'user', 'session', 'product', 'outlet'];

function AuditTab() {
  const { outletName } = useAuth();
  const [entityType, setEntityType] = useState('');
  const [open, setOpen] = useState<AuditRow | null>(null);
  const list = useQuery({ queryKey: ['audit', entityType], queryFn: () => api.get<AuditRow[]>('/audit-logs', { entityType, limit: 200 }) });
  return (
    <Card flush title={<SelectField aria-label="Record type" value={entityType} onChange={(e) => setEntityType(e.target.value)} options={ENTITY_TYPES.map((t) => ({ value: t, label: t ? titleCase(t) : 'Everything' }))} />}>
      <DataTable
        rows={list.data}
        loading={list.isLoading}
        error={list.error}
        onRetry={() => list.refetch()}
        rowKey={(a) => String(a.id)}
        onRowClick={setOpen}
        columns={[
          { key: 't', header: 'When', render: (a) => dateTime(a.createdAt) },
          { key: 'a', header: 'Action', render: (a) => titleCase(a.action) },
          { key: 'w', header: 'Who', render: (a) => a.actorName ?? <span className="subtle">System / anonymous</span> },
          { key: 'o', header: 'Outlet', render: (a) => (a.outletId ? outletName(a.outletId) : '—'), hideOnMobile: true },
          { key: 'ip', header: 'IP', render: (a) => <span className="mono">{a.ipAddress ?? '—'}</span>, hideOnMobile: true },
        ]}
      />
      {open && (
        <Modal wide title={titleCase(open.action)} onClose={() => setOpen(null)}>
          <div className="stack">
            <div className="muted">{dateTime(open.createdAt)} · {open.actorName ?? 'System'} · {open.entityType} {open.entityId}</div>
            <div className="grid-2">
              <div><b>Before</b><pre className="mono" style={{ whiteSpace: 'pre-wrap', fontSize: 12 }}>{open.before ? JSON.stringify(open.before, null, 2) : '—'}</pre></div>
              <div><b>After</b><pre className="mono" style={{ whiteSpace: 'pre-wrap', fontSize: 12 }}>{open.after ? JSON.stringify(open.after, null, 2) : '—'}</pre></div>
            </div>
          </div>
        </Modal>
      )}
    </Card>
  );
}
