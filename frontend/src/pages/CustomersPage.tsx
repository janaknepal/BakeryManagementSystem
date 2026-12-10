import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../lib/api';
import { date, money } from '../lib/format';
import { useDebounced } from '../lib/hooks';
import type { Customer } from '../lib/types';
import { Badge, Button, Card, ErrorBox, PageHeader, SearchInput, TextAreaField, TextField } from '../components/ui';
import { DataTable } from '../components/DataTable';
import { Modal, useToast } from '../components/overlays';

export function CustomersPage() {
  const [q, setQ] = useState('');
  const dq = useDebounced(q);
  const [editing, setEditing] = useState<Customer | 'new' | null>(null);
  const [viewing, setViewing] = useState<string | null>(null);
  const list = useQuery({ queryKey: ['customers', dq], queryFn: () => api.get<Customer[]>('/customers', { q: dq, limit: 200 }) });

  return (
    <div className="stack-lg">
      <PageHeader title="Customers" subtitle="Regulars, phone numbers and purchase history" actions={<Button variant="primary" onClick={() => setEditing('new')}>+ New customer</Button>} />
      <Card flush title={<SearchInput value={q} onChange={setQ} placeholder="Search name or phone…" />}>
        <DataTable
          rows={list.data}
          loading={list.isLoading}
          error={list.error}
          onRetry={() => list.refetch()}
          rowKey={(c) => c.id}
          onRowClick={(c) => setViewing(c.id)}
          columns={[
            { key: 'name', header: 'Name', render: (c) => <b>{c.fullName}</b>, sortValue: (c) => c.fullName },
            { key: 'phone', header: 'Phone', render: (c) => <span className="mono">{c.phone}</span> },
            { key: 'visits', header: 'Visits', numeric: true, render: (c) => c.visits ?? 0, sortValue: (c) => c.visits ?? 0, hideOnMobile: true },
            { key: 'spent', header: 'Total spent', numeric: true, render: (c) => money(c.totalSpent ?? 0), sortValue: (c) => c.totalSpent ?? 0 },
          ]}
        />
      </Card>
      {editing && <CustomerForm customer={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
      {viewing && <CustomerDetail id={viewing} onClose={() => setViewing(null)} onEdit={(c) => { setViewing(null); setEditing(c); }} />}
    </div>
  );
}

function CustomerDetail({ id, onClose, onEdit }: { id: string; onClose: () => void; onEdit: (c: Customer) => void }) {
  const q = useQuery({
    queryKey: ['customer', id],
    queryFn: () => api.get<Customer & { recentSales: { id: string; billNo: string; grandTotal: number; status: string; createdAt: string }[]; orders: { id: string; orderNo: string; title: string; status: string; dueAt: string; totalAmount: number }[] }>(`/customers/${id}`),
  });
  const c = q.data;
  return (
    <Modal title={c?.fullName ?? 'Customer'} onClose={onClose} wide footer={c && <Button onClick={() => onEdit(c)}>Edit details</Button>}>
      {q.error ? <ErrorBox error={q.error} /> : !c ? null : (
        <div className="stack">
          <div className="row"><span className="mono">{c.phone}</span>{c.email && <span className="subtle">· {c.email}</span>}</div>
          {c.address && <p className="muted">{c.address}</p>}
          {c.notes && <div className="alert alert-info">{c.notes}</div>}
          <h3>Recent bills</h3>
          <DataTable rows={c.recentSales} rowKey={(s) => s.id} pageSize={8} empty={<p className="subtle">No purchases yet.</p>} columns={[
            { key: 'b', header: 'Bill', render: (s) => <span className="mono">{s.billNo}</span> },
            { key: 'd', header: 'Date', render: (s) => date(s.createdAt) },
            { key: 's', header: 'Status', render: (s) => <Badge status={s.status} /> },
            { key: 't', header: 'Total', numeric: true, render: (s) => money(s.grandTotal) },
          ]} />
          <h3>Cake orders</h3>
          <DataTable rows={c.orders} rowKey={(o) => o.id} pageSize={8} empty={<p className="subtle">No orders yet.</p>} columns={[
            { key: 'n', header: 'Order', render: (o) => <span className="mono">{o.orderNo}</span> },
            { key: 'ti', header: 'Cake', render: (o) => o.title },
            { key: 'd', header: 'Due', render: (o) => date(o.dueAt) },
            { key: 's', header: 'Status', render: (o) => <Badge status={o.status} /> },
          ]} />
        </div>
      )}
    </Modal>
  );
}

export function CustomerForm({ customer, onClose, onSaved, initialPhone }: { customer: Customer | null; onClose: () => void; onSaved?: (c: Customer) => void; initialPhone?: string }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [form, setForm] = useState({ fullName: customer?.fullName ?? '', phone: customer?.phone ?? initialPhone ?? '', email: customer?.email ?? '', address: customer?.address ?? '', notes: customer?.notes ?? '' });
  const save = useMutation({
    mutationFn: () => {
      const body = { ...form, email: form.email || undefined };
      return customer ? api.patch<Customer>(`/customers/${customer.id}`, body) : api.post<Customer>('/customers', body);
    },
    onSuccess: (c) => {
      toast(customer ? 'Customer updated' : 'Customer added', 'success');
      void qc.invalidateQueries({ queryKey: ['customers'] });
      void qc.invalidateQueries({ queryKey: ['customer'] });
      onSaved?.(c);
      onClose();
    },
  });
  const fe = save.error instanceof ApiError ? save.error.fieldErrors : {};
  const submit = (e: FormEvent) => {
    e.preventDefault();
    save.mutate();
  };
  return (
    <Modal title={customer ? 'Edit customer' : 'New customer'} onClose={onClose} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" type="submit" form="customer-form" loading={save.isPending}>Save</Button></>}>
      <form id="customer-form" className="stack" onSubmit={submit}>
        {save.error && !Object.keys(fe).length && <ErrorBox error={save.error} />}
        <TextField label="Full name" value={form.fullName} onChange={(e) => setForm({ ...form, fullName: e.target.value })} required maxLength={120} error={fe.fullName} />
        <TextField label="Phone" type="tel" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} required error={fe.phone} />
        <TextField label="Email (optional)" type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} error={fe.email} />
        <TextField label="Address (optional)" value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} maxLength={255} />
        <TextAreaField label="Notes (optional)" value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} maxLength={255} />
      </form>
    </Modal>
  );
}

/** Compact customer selector used in the POS and order forms (search by phone/name, or add new). */
export function CustomerPicker({ value, onChange }: { value: Customer | null; onChange: (c: Customer | null) => void }) {
  const [q, setQ] = useState('');
  const dq = useDebounced(q);
  const [adding, setAdding] = useState(false);
  const results = useQuery({ queryKey: ['customers', 'pick', dq], queryFn: () => api.get<Customer[]>('/customers', { q: dq, limit: 6 }), enabled: dq.trim().length >= 2 });

  if (value) {
    return (
      <div className="row-between alert alert-info" style={{ padding: '6px 10px' }}>
        <span>👤 <b>{value.fullName}</b> <span className="mono">{value.phone}</span></span>
        <button className="btn btn-ghost btn-sm" onClick={() => onChange(null)} aria-label="Remove customer">✕</button>
      </div>
    );
  }
  return (
    <div className="menu-anchor">
      <input className="input" placeholder="Customer phone or name (optional)" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Find customer" />
      {dq.trim().length >= 2 && (
        <div className="menu" style={{ left: 0, right: 0 }}>
          {results.data?.map((c) => (
            <button key={c.id} onClick={() => { onChange(c); setQ(''); }}>{c.fullName} · <span className="mono">{c.phone}</span></button>
          ))}
          <button onClick={() => setAdding(true)}>+ Add “{q}” as new customer</button>
        </div>
      )}
      {adding && <CustomerForm customer={null} initialPhone={/^[+\d\s-]+$/.test(q) ? q : ''} onClose={() => setAdding(false)} onSaved={(c) => { onChange(c); setQ(''); }} />}
    </div>
  );
}
