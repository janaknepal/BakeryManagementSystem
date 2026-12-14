import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { dateTime, fromMinor, money, titleCase, toMinor } from '../lib/format';
import { useDebounced, useOpenParam, useOutletScope } from '../lib/hooks';
import type { Customer, OrderDetail, OrderSummary, PaymentMethod } from '../lib/types';
import { Badge, Button, Card, ErrorBox, PageHeader, SearchInput, Segmented, SelectField, TextAreaField, TextField } from '../components/ui';
import { DataTable } from '../components/DataTable';
import { Modal, useToast } from '../components/overlays';
import { CustomerPicker } from './CustomersPage';

import { METHOD_OPTIONS, methodLabel, referenceError } from '../lib/payments';
const FILTERS = { open: 'PLACED,IN_PRODUCTION,READY', ready: 'READY', done: 'DELIVERED,CANCELLED', all: '' } as const;

export function OrdersPage() {
  const scope = useOutletScope();
  const [filter, setFilter] = useState<keyof typeof FILTERS>('open');
  const [q, setQ] = useState('');
  const dq = useDebounced(q);
  const [creating, setCreating] = useState(false);
  const [open, setOpen] = useOpenParam();
  const list = useQuery({ queryKey: ['orders', scope, filter, dq], queryFn: () => api.get<OrderSummary[]>('/orders', { outletId: scope, status: FILTERS[filter], q: dq, limit: 200 }), refetchInterval: 60_000 });

  return (
    <div className="stack-lg">
      <PageHeader title="Custom cake orders" subtitle="Advance orders, production status and pickup" actions={<Button variant="primary" onClick={() => setCreating(true)}>+ New order</Button>} />
      <Card flush title={<div className="toolbar"><Segmented label="Order filter" value={filter} onChange={setFilter} options={[{ value: 'open', label: 'Open' }, { value: 'ready', label: 'Ready' }, { value: 'done', label: 'Closed' }, { value: 'all', label: 'All' }]} /><SearchInput value={q} onChange={setQ} placeholder="Order no, name or phone…" /></div>}>
        <DataTable
          rows={list.data}
          loading={list.isLoading}
          error={list.error}
          onRetry={() => list.refetch()}
          rowKey={(o) => o.id}
          onRowClick={(o) => setOpen(o.id)}
          columns={[
            { key: 'due', header: 'Due', render: (o) => <span style={{ color: new Date(o.dueAt) < new Date() && !['DELIVERED', 'CANCELLED'].includes(o.status) ? 'var(--critical)' : undefined }}>{dateTime(o.dueAt)}</span>, sortValue: (o) => o.dueAt },
            { key: 'no', header: 'Order', render: (o) => <span className="mono">{o.orderNo}</span>, hideOnMobile: true },
            { key: 'title', header: 'Cake', render: (o) => <b>{o.title}</b> },
            { key: 'cust', header: 'Customer', render: (o) => <>{o.customerName}<br /><span className="subtle mono">{o.customerPhone}</span></>, hideOnMobile: true },
            { key: 'pickup', header: 'Pickup', render: (o) => o.pickupOutletName, hideOnMobile: true },
            { key: 'status', header: 'Status', render: (o) => <Badge status={o.status} /> },
            { key: 'due-amt', header: 'Balance due', numeric: true, render: (o) => (o.balanceDue > 0 ? money(o.balanceDue) : <Badge tone="good">Paid</Badge>), sortValue: (o) => o.balanceDue },
          ]}
        />
      </Card>
      {creating && <OrderForm onClose={() => setCreating(false)} onCreated={(id) => { setCreating(false); setOpen(id); }} />}
      {open && <OrderDetailModal id={open} onClose={() => setOpen(null)} />}
    </div>
  );
}

function OrderForm({ onClose, onCreated }: { onClose: () => void; onCreated: (id: string) => void }) {
  const { me, homeOutlet, isOwner } = useAuth();
  const qc = useQueryClient();
  const toast = useToast();
  const tomorrow = new Date(Date.now() + 86_400_000);
  tomorrow.setHours(16, 0, 0, 0);
  const local = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  const [customer, setCustomer] = useState<Customer | null>(null);
  const [f, setF] = useState({
    outletId: homeOutlet?.id ?? '',
    pickupOutletId: homeOutlet?.id ?? '',
    title: '',
    flavor: '',
    weightGrams: '1000',
    messageOnCake: '',
    designNotes: '',
    dueAt: local(tomorrow),
    total: '',
    advance: '',
    advanceMethod: 'CASH',
    advanceRef: '',
  });
  const create = useMutation({
    mutationFn: () =>
      api.post<OrderDetail>('/orders', {
        outletId: f.outletId,
        pickupOutletId: f.pickupOutletId,
        customerId: customer?.id,
        title: f.title,
        specifications: { flavor: f.flavor || undefined, weightGrams: f.weightGrams ? Number(f.weightGrams) : undefined, messageOnCake: f.messageOnCake || undefined, designNotes: f.designNotes || undefined },
        dueAt: new Date(f.dueAt).toISOString(),
        totalAmount: toMinor(f.total),
        advance: f.advance && toMinor(f.advance) > 0 ? { method: f.advanceMethod, amount: toMinor(f.advance), reference: f.advanceMethod === 'CASH' ? undefined : f.advanceRef.trim() } : undefined,
      }),
    onSuccess: (o) => {
      toast(`Order ${o.orderNo} placed`, 'success');
      void qc.invalidateQueries({ queryKey: ['orders'] });
      onCreated(o.id);
    },
  });
  const total = toMinor(f.total || '0');
  const advance = toMinor(f.advance || '0');
  const advanceRefBad = advance > 0 && !!referenceError(f.advanceMethod as PaymentMethod, f.advanceRef);
  const invalid = !customer || !f.title || Number.isNaN(total) || total <= 0 || Number.isNaN(advance) || advance > total || advanceRefBad;
  const outlets = (me?.outlets ?? []).map((o) => ({ value: o.id, label: o.name }));
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!invalid) create.mutate();
  };
  return (
    <Modal wide title="New cake order" onClose={onClose} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" type="submit" form="order-form" disabled={invalid} loading={create.isPending}>Place order</Button></>}>
      <form id="order-form" className="stack" onSubmit={submit}>
        {create.error && <ErrorBox error={create.error} />}
        <div className="field"><label>Customer</label><CustomerPicker value={customer} onChange={setCustomer} /></div>
        <div className="form-grid">
          <TextField label="Cake / item" value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} placeholder="e.g. Birthday cake 2 lb" required maxLength={120} />
          <TextField label="Flavour" value={f.flavor} onChange={(e) => setF({ ...f, flavor: e.target.value })} maxLength={60} />
          <TextField label="Weight (grams)" inputMode="numeric" value={f.weightGrams} onChange={(e) => setF({ ...f, weightGrams: e.target.value.replace(/\D/g, '') })} />
          <TextField label="Message on cake" value={f.messageOnCake} onChange={(e) => setF({ ...f, messageOnCake: e.target.value })} maxLength={120} />
        </div>
        <TextAreaField label="Design notes" value={f.designNotes} onChange={(e) => setF({ ...f, designNotes: e.target.value })} maxLength={500} />
        <div className="form-grid">
          <TextField label="Due (date & time)" type="datetime-local" value={f.dueAt} onChange={(e) => setF({ ...f, dueAt: e.target.value })} required />
          {isOwner && <SelectField label="Taken at" value={f.outletId} onChange={(e) => setF({ ...f, outletId: e.target.value })} options={outlets} />}
          <SelectField label="Pickup at" value={f.pickupOutletId} onChange={(e) => setF({ ...f, pickupOutletId: e.target.value })} options={outlets} />
          <TextField label="Order total" inputMode="decimal" value={f.total} onChange={(e) => setF({ ...f, total: e.target.value })} required error={f.total && (Number.isNaN(total) || total <= 0) ? 'Enter an amount' : undefined} />
          <TextField label="Advance paid now" inputMode="decimal" value={f.advance} onChange={(e) => setF({ ...f, advance: e.target.value })} error={advance > total ? 'More than the total' : undefined} />
          <SelectField label="Advance method" value={f.advanceMethod} onChange={(e) => setF({ ...f, advanceMethod: e.target.value })} options={METHOD_OPTIONS} />
          {f.advanceMethod !== 'CASH' && <TextField label="Transaction ID / reference" value={f.advanceRef} onChange={(e) => setF({ ...f, advanceRef: e.target.value })} maxLength={80} error={f.advanceRef ? referenceError(f.advanceMethod as PaymentMethod, f.advanceRef) : undefined} hint={f.advanceRef ? undefined : 'Required for non-cash payments'} />}
        </div>
      </form>
    </Modal>
  );
}

function OrderDetailModal({ id, onClose }: { id: string; onClose: () => void }) {
  const { isOwner, me, homeOutlet, outletName } = useAuth();
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({ queryKey: ['order', id], queryFn: () => api.get<OrderDetail>(`/orders/${id}`) });
  const [pay, setPay] = useState({ amount: '', method: 'CASH' as PaymentMethod, reference: '' });
  const [cancelling, setCancelling] = useState(false);
  const o = q.data;
  const refresh = (msg: string) => {
    toast(msg, 'success');
    void qc.invalidateQueries({ queryKey: ['orders'] });
    void qc.invalidateQueries({ queryKey: ['order', id] });
  };
  const act = useMutation({
    mutationFn: (fn: () => Promise<unknown>) => fn(),
    onError: (e) => toast(e instanceof ApiError ? e.message : 'Action failed', 'error'),
  });
  const payOutlet = isOwner ? (me?.outlets.find((x) => x.id === o?.pickupOutletId)?.id ?? homeOutlet?.id) : homeOutlet?.id;

  if (!o) return <Modal title="Order" onClose={onClose}>{q.error ? <ErrorBox error={q.error} /> : null}</Modal>;
  const open = !['DELIVERED', 'CANCELLED'].includes(o.status);
  const spec = o.specifications ?? {};
  return (
    <Modal wide title={`${o.orderNo} · ${o.title}`} onClose={onClose}>
      <div className="stack">
        <div className="row"><Badge status={o.status} /><span className="muted">Due {dateTime(o.dueAt)} · pickup at {outletName(o.pickupOutletId)}</span></div>
        <div className="grid-2">
          <div className="stack" style={{ gap: 4 }}>
            <b>{o.customer.fullName}</b><span className="mono">{o.customer.phone}</span>
            {Object.entries(spec).filter(([, v]) => v !== undefined && v !== '').map(([k, v]) => <span key={k}><span className="subtle">{titleCase(k.replace(/([A-Z])/g, '_$1'))}:</span> {String(v)}</span>)}
            {o.cancelReason && <div className="alert alert-critical">Cancelled: {o.cancelReason}</div>}
          </div>
          <table className="table">
            <tbody>
              <tr><td>Order total</td><td className="num">{money(o.totalAmount)}</td></tr>
              {o.payments.map((p) => <tr key={p.id}><td className="subtle">{p.amount < 0 ? 'Refund' : 'Paid'} · {methodLabel(p.method)}{p.reference ? ` (${p.reference})` : ''} · {dateTime(p.createdAt)}</td><td className="num">{money(p.amount)}</td></tr>)}
              <tr><td><b>Balance due</b></td><td className="num"><b>{money(o.balanceDue)}</b></td></tr>
            </tbody>
          </table>
        </div>

        {open && o.balanceDue > 0 && (
          <div className="card card-body row" style={{ alignItems: 'flex-end' }}>
            <div className="grow"><TextField label="Collect payment" inputMode="decimal" value={pay.amount} placeholder={fromMinor(o.balanceDue)} onChange={(e) => setPay({ ...pay, amount: e.target.value })} /></div>
            <div style={{ minWidth: 160 }}><SelectField label="Method" value={pay.method} onChange={(e) => setPay({ ...pay, method: e.target.value as PaymentMethod })} options={METHOD_OPTIONS} /></div>
            {pay.method !== 'CASH' && <div style={{ minWidth: 180 }}><TextField label="Transaction ID" value={pay.reference} onChange={(e) => setPay({ ...pay, reference: e.target.value })} maxLength={80} /></div>}
            <Button variant="primary" loading={act.isPending} disabled={!!referenceError(pay.method, pay.reference)} onClick={() => act.mutate(async () => {
              await api.post(`/orders/${id}/payments`, { outletId: payOutlet, method: pay.method, amount: toMinor(pay.amount || fromMinor(o.balanceDue)), reference: pay.method === 'CASH' ? undefined : pay.reference.trim() });
              setPay({ amount: '', method: 'CASH', reference: '' });
              refresh('Payment recorded');
            })}>Record payment</Button>
          </div>
        )}

        <div className="row" style={{ justifyContent: 'flex-end' }}>
          {isOwner && o.status === 'PLACED' && <Button onClick={() => act.mutate(async () => { await api.post(`/orders/${id}/status`, { status: 'IN_PRODUCTION' }); refresh('Marked in production'); })}>Start production</Button>}
          {isOwner && ['PLACED', 'IN_PRODUCTION'].includes(o.status) && <Button onClick={() => act.mutate(async () => { await api.post(`/orders/${id}/status`, { status: 'READY' }); refresh('Marked ready for pickup'); })}>Mark ready</Button>}
          {isOwner && open && (
            <Button variant="danger" onClick={() => setCancelling(true)}>Cancel order</Button>
          )}
          {o.status === 'READY' && <Button variant="primary" disabled={o.balanceDue > 0} title={o.balanceDue > 0 ? 'Collect the balance first' : undefined} onClick={() => act.mutate(async () => { await api.post(`/orders/${id}/deliver`); refresh('Order delivered'); })}>Hand over to customer</Button>}
        </div>
      </div>
      {cancelling && <CancelOrderModal order={o} onClose={() => setCancelling(false)} onDone={() => { setCancelling(false); refresh('Order cancelled'); }} />}
    </Modal>
  );
}

function CancelOrderModal({ order, onClose, onDone }: { order: OrderDetail; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState('');
  const [refund, setRefund] = useState(order.paidAmount > 0 ? fromMinor(order.paidAmount) : '');
  const [method, setMethod] = useState<PaymentMethod>('CASH');
  const [reference, setReference] = useState('');
  const refundMinor = refund ? toMinor(refund) : 0;
  const bad = Number.isNaN(refundMinor) || refundMinor > order.paidAmount || (refundMinor > 0 && !!referenceError(method, reference));
  const m = useMutation({
    mutationFn: () => api.post(`/orders/${order.id}/cancel`, { reason, refund: refundMinor > 0 ? { method, amount: refundMinor, reference: method === 'CASH' ? undefined : reference.trim() } : undefined }),
    onSuccess: onDone,
  });
  return (
    <Modal title={`Cancel ${order.orderNo}?`} onClose={onClose} footer={<><Button onClick={onClose}>Go back</Button><Button variant="danger" disabled={reason.trim().length < 3 || bad} loading={m.isPending} onClick={() => m.mutate()}>Cancel order</Button></>}>
      <div className="stack">
        {m.error && <ErrorBox error={m.error} />}
        <TextAreaField label="Reason (required)" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={255} />
        {order.paidAmount > 0 && (
          <div className="form-grid">
            <TextField label={`Refund now (paid ${money(order.paidAmount)})`} inputMode="decimal" value={refund} onChange={(e) => setRefund(e.target.value)} error={bad ? 'Must not exceed what was paid' : undefined} hint="Leave empty to keep the advance" />
            <SelectField label="Refund method" value={method} onChange={(e) => setMethod(e.target.value as PaymentMethod)} options={METHOD_OPTIONS} />
            {method !== 'CASH' && <TextField label="Transaction ID / reference" value={reference} onChange={(e) => setReference(e.target.value)} maxLength={80} error={reference ? referenceError(method as PaymentMethod, reference) : undefined} hint={reference ? undefined : 'Required for non-cash payments'} />}
          </div>
        )}
      </div>
    </Modal>
  );
}
