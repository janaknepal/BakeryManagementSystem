import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { dateTime, int, qty } from '../lib/format';
import { useOpenParam, useOutletScope } from '../lib/hooks';
import type { Balance, Outlet, Product, TransferDetail, TransferSummary } from '../lib/types';
import { Badge, Button, Card, ErrorBox, PageHeader, Segmented, SelectField, TextField } from '../components/ui';
import { DataTable } from '../components/DataTable';
import { Modal, useConfirm, useToast } from '../components/overlays';

const FILTERS = { open: 'REQUESTED,DRAFT,DISPATCHED,PARTIALLY_RECEIVED', done: 'RECEIVED,CLOSED_SHORT,CANCELLED', all: '' } as const;

export function TransfersPage() {
  const scope = useOutletScope();
  const [filter, setFilter] = useState<keyof typeof FILTERS>('open');
  const [creating, setCreating] = useState(false);
  const [open, setOpen] = useOpenParam();
  const { isOwner } = useAuth();
  const list = useQuery({ queryKey: ['transfers', scope, filter], queryFn: () => api.get<TransferSummary[]>('/transfers', { outletId: scope, status: FILTERS[filter], limit: 200 }), refetchInterval: 30_000 });
  return (
    <div className="stack-lg">
      <PageHeader
        title="Stock transfers"
        subtitle="Stock leaves the sender when dispatched and arrives only when the receiver confirms what was received."
        actions={<Button variant="primary" onClick={() => setCreating(true)}>{isOwner ? '+ New transfer' : '+ Request stock'}</Button>}
      />
      <Card flush title={<Segmented label="Transfer filter" value={filter} onChange={setFilter} options={[{ value: 'open', label: 'Open' }, { value: 'done', label: 'Closed' }, { value: 'all', label: 'All' }]} />}>
        <DataTable
          rows={list.data}
          loading={list.isLoading}
          error={list.error}
          onRetry={() => list.refetch()}
          rowKey={(t) => t.id}
          onRowClick={(t) => setOpen(t.id)}
          columns={[
            { key: 'no', header: 'Transfer', render: (t) => <span className="mono">{t.transferNo}</span>, sortValue: (t) => t.transferNo },
            { key: 'route', header: 'Route', render: (t) => <>{t.fromOutletName} → {t.toOutletName}</> },
            { key: 'status', header: 'Status', render: (t) => <Badge status={t.status} /> },
            { key: 'lines', header: 'Items', numeric: true, render: (t) => t.lineCount, hideOnMobile: true },
            { key: 'qty', header: 'Received / sent', numeric: true, render: (t) => `${int(t.totalReceived)} / ${int(t.totalSent)}`, hideOnMobile: true },
            { key: 'created', header: 'Created', render: (t) => <>{dateTime(t.createdAt)}<br /><span className="subtle">{t.createdBy}</span></>, sortValue: (t) => t.createdAt, hideOnMobile: true },
          ]}
        />
      </Card>
      {creating && <CreateTransfer onClose={() => setCreating(false)} onCreated={(id) => { setCreating(false); setOpen(id); }} />}
      {open && <TransferModal id={open} onClose={() => setOpen(null)} />}
    </div>
  );
}

function CreateTransfer({ onClose, onCreated }: { onClose: () => void; onCreated: (id: string) => void }) {
  const { isOwner, homeOutlet } = useAuth();
  const toast = useToast();
  const qc = useQueryClient();
  const outlets = useQuery({ queryKey: ['outlet-directory'], queryFn: () => api.get<Outlet[]>('/outlets/directory') });
  const main = outlets.data?.find((o) => o.type === 'MAIN');
  // Owner sends from main to a branch by default; a cashier requests from main to their own outlet.
  const [from, setFrom] = useState<string>('');
  const [to, setTo] = useState<string>('');
  const fromId = from || (isOwner ? homeOutlet?.id : main?.id) || '';
  const toId = to || (isOwner ? outlets.data?.find((o) => o.id !== fromId)?.id : homeOutlet?.id) || '';
  const [itemType, setItemType] = useState<'PRODUCT' | 'INGREDIENT'>('PRODUCT');
  const [lines, setLines] = useState<{ itemId: string; quantity: string }[]>([{ itemId: '', quantity: '' }]);
  const [notes, setNotes] = useState('');

  // Owner can see source stock; a cashier sees the product catalogue (stock of main is not shown to them).
  const sourceStock = useQuery({
    queryKey: ['balances', fromId, itemType, 'transfer'],
    queryFn: () => api.get<Balance[]>('/inventory/balances', { outletId: fromId, itemType }),
    enabled: isOwner && !!fromId,
  });
  const products = useQuery({ queryKey: ['products', 'catalogue'], queryFn: () => api.get<Product[]>('/products'), enabled: !isOwner });
  const options = useMemo(() => {
    if (isOwner) return (sourceStock.data ?? []).map((b) => ({ value: b.itemId, label: `${b.name} — ${qty(b.quantity, b.baseUnit)} available`, max: b.quantity, unit: b.baseUnit }));
    return (products.data ?? []).filter((p) => p.isActive).map((p) => ({ value: p.id, label: p.name, max: Infinity, unit: p.baseUnit }));
  }, [isOwner, sourceStock.data, products.data]);

  const parsed = lines.map((l) => ({ itemId: l.itemId, quantity: Number(l.quantity) }));
  const lineError = (i: number) => {
    const o = options.find((x) => x.value === parsed[i].itemId);
    return o && parsed[i].quantity > o.max ? 'More than available' : undefined;
  };
  const dupes = new Set(parsed.map((l) => l.itemId)).size !== parsed.length;
  const invalid = !fromId || !toId || fromId === toId || dupes || parsed.some((l, i) => !l.itemId || !Number.isInteger(l.quantity) || l.quantity <= 0 || lineError(i));
  const m = useMutation({
    mutationFn: () => api.post<TransferDetail>('/transfers', { fromOutletId: fromId, toOutletId: toId, notes: notes || undefined, lines: parsed }),
    onSuccess: (t) => {
      toast(t.status === 'REQUESTED' ? `Request ${t.transferNo} sent to ${t.fromOutlet.name}` : `Transfer ${t.transferNo} drafted – dispatch it when the goods leave`, 'success');
      void qc.invalidateQueries({ queryKey: ['transfers'] });
      onCreated(t.id);
    },
  });
  const set = (i: number, patch: Partial<(typeof lines)[number]>) => setLines(lines.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  const outletOpts = (outlets.data ?? []).map((o) => ({ value: o.id, label: o.name }));
  return (
    <Modal wide title={isOwner ? 'New transfer' : 'Request stock'} onClose={onClose} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" disabled={invalid} loading={m.isPending} onClick={() => m.mutate()}>{isOwner ? 'Create draft' : 'Send request'}</Button></>}>
      <div className="stack">
        {m.error && <ErrorBox error={m.error} />}
        {outlets.error && <ErrorBox error={outlets.error} />}
        <div className="form-grid">
          <SelectField label="From" value={fromId} onChange={(e) => { setFrom(e.target.value); setLines([{ itemId: '', quantity: '' }]); }} options={outletOpts} disabled={!isOwner} />
          <SelectField label="To" value={toId} onChange={(e) => setTo(e.target.value)} options={outletOpts.filter((o) => o.value !== fromId)} disabled={!isOwner} />
        </div>
        {isOwner && <Segmented label="Item type" value={itemType} onChange={(t) => { setItemType(t); setLines([{ itemId: '', quantity: '' }]); }} options={[{ value: 'PRODUCT', label: 'Products' }, { value: 'INGREDIENT', label: 'Ingredients' }]} />}
        {lines.map((l, i) => (
          <div key={i} className="row" style={{ alignItems: 'flex-end' }}>
            <div className="grow"><SelectField label={i === 0 ? 'Item' : undefined} placeholder="Choose…" value={l.itemId} onChange={(e) => set(i, { itemId: e.target.value })} options={options.map(({ value, label }) => ({ value, label }))} /></div>
            <div style={{ width: 140 }}><TextField label={i === 0 ? 'Quantity' : undefined} inputMode="numeric" value={l.quantity} onChange={(e) => set(i, { quantity: e.target.value.replace(/\D/g, '') })} error={lineError(i)} /></div>
            <Button variant="ghost" aria-label="Remove line" disabled={lines.length === 1} onClick={() => setLines(lines.filter((_, j) => j !== i))}>✕</Button>
          </div>
        ))}
        {dupes && <div className="alert alert-warning">Each item can appear only once.</div>}
        <div><Button size="sm" onClick={() => setLines([...lines, { itemId: '', quantity: '' }])}>+ Add item</Button></div>
        <TextField label="Notes" value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={255} />
      </div>
    </Modal>
  );
}

function TransferModal({ id, onClose }: { id: string; onClose: () => void }) {
  const { isOwner, me } = useAuth();
  const toast = useToast();
  const confirm = useConfirm();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['transfer', id], queryFn: () => api.get<TransferDetail>(`/transfers/${id}`) });
  const [receiving, setReceiving] = useState<Record<string, string> | null>(null);
  const [note, setNote] = useState('');
  const t = q.data;
  const can = (outletId: string) => isOwner || (me?.outlets.some((o) => o.id === outletId) ?? false);
  const done = (msg: string) => {
    toast(msg, 'success');
    for (const k of ['transfers', 'transfer', 'balances', 'products', 'report']) void qc.invalidateQueries({ queryKey: [k] });
    setReceiving(null);
  };
  const act = useMutation({ mutationFn: (fn: () => Promise<unknown>) => fn(), onError: (e) => toast(e instanceof ApiError ? e.message : 'Action failed', 'error') });
  if (!t) return <Modal title="Transfer" onClose={onClose}>{q.error ? <ErrorBox error={q.error} /> : null}</Modal>;

  const receivable = ['DISPATCHED', 'PARTIALLY_RECEIVED'].includes(t.status) && can(t.toOutletId);
  const startReceive = () => setReceiving(Object.fromEntries(t.lines.map((l) => [l.id, String(l.outstanding)])));
  const receiveLines = receiving ? t.lines.map((l) => ({ lineId: l.id, quantity: Number(receiving[l.id] || 0) })) : [];
  const receiveInvalid = receiveLines.some((r, i) => !Number.isInteger(r.quantity) || r.quantity < 0 || r.quantity > t.lines[i].outstanding) || receiveLines.every((r) => r.quantity === 0);

  return (
    <Modal wide title={`${t.transferNo} · ${t.fromOutlet.name} → ${t.toOutlet.name}`} onClose={onClose}>
      <div className="stack">
        <div className="row"><Badge status={t.status} /><span className="muted">Created {dateTime(t.createdAt)}{t.dispatchedAt ? ` · dispatched ${dateTime(t.dispatchedAt)}` : ''}</span></div>
        {t.notes && <div className="muted">Note: {t.notes}</div>}
        {t.closeReason && <div className="alert alert-warning">{t.status === 'CANCELLED' ? 'Cancelled' : 'Closed short'}: {t.closeReason}</div>}
        <div className="table-wrap">
          <table className="table">
            <thead><tr><th>Item</th><th className="num">Sent</th><th className="num">Received</th><th className="num">Written off</th><th className="num">{receiving ? 'Receiving now' : 'Outstanding'}</th></tr></thead>
            <tbody>
              {t.lines.map((l) => (
                <tr key={l.id}>
                  <td>{l.itemName}<br /><span className="subtle mono">{l.sku}</span></td>
                  <td className="num">{qty(l.quantitySent, l.baseUnit)}</td>
                  <td className="num">{qty(l.quantityReceived, l.baseUnit)}</td>
                  <td className="num">{l.quantityWrittenOff ? qty(l.quantityWrittenOff, l.baseUnit) : '—'}</td>
                  <td className="num">
                    {receiving ? (
                      <input className="input" style={{ width: 100, textAlign: 'right' }} inputMode="numeric" aria-label={`Receive ${l.itemName}`} value={receiving[l.id]} disabled={l.outstanding === 0} onChange={(e) => setReceiving({ ...receiving, [l.id]: e.target.value.replace(/\D/g, '') })} />
                    ) : l.outstanding ? <b>{qty(l.outstanding, l.baseUnit)}</b> : '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {t.receipts.length > 0 && (
          <div className="subtle">Receipts: {t.receipts.map((r) => `${dateTime(r.receivedAt)} by ${r.receivedBy}${r.note ? ` (${r.note})` : ''}`).join(' · ')}</div>
        )}
        {receiving && (
          <>
            <TextField label="Receiving note (e.g. 3 croissants crushed)" value={note} onChange={(e) => setNote(e.target.value)} maxLength={255} />
            {receiveLines.some((r, i) => r.quantity < t.lines[i].outstanding) && <div className="alert alert-warning">This is a partial receipt. The rest stays outstanding until received or written off by the owner.</div>}
          </>
        )}
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          {['DRAFT', 'REQUESTED'].includes(t.status) && (can(t.fromOutletId) || (t.status === 'REQUESTED' && can(t.toOutletId))) && (
            <Button variant="danger" onClick={async () => {
              const reason = await confirm({ title: `Cancel ${t.transferNo}?`, message: 'No stock has moved yet.', requireReason: true, danger: true, confirmLabel: 'Cancel transfer' });
              if (reason) act.mutate(async () => { await api.post(`/transfers/${id}/cancel`, { reason }); done('Transfer cancelled'); });
            }}>Cancel</Button>
          )}
          {['DRAFT', 'REQUESTED'].includes(t.status) && can(t.fromOutletId) && (
            <Button variant="primary" loading={act.isPending} onClick={async () => {
              if (await confirm({ title: 'Dispatch now?', message: `Stock will leave ${t.fromOutlet.name} immediately.`, confirmLabel: 'Dispatch' })) act.mutate(async () => { await api.post(`/transfers/${id}/dispatch`); done('Dispatched – waiting for the receiver'); });
            }}>Dispatch</Button>
          )}
          {isOwner && ['DISPATCHED', 'PARTIALLY_RECEIVED'].includes(t.status) && !receiving && (
            <Button onClick={async () => {
              const reason = await confirm({ title: 'Close short?', message: 'Outstanding quantities are written off as transfer loss.', requireReason: true, danger: true, confirmLabel: 'Close short' });
              if (reason) act.mutate(async () => { await api.post(`/transfers/${id}/close-short`, { reason }); done('Transfer closed'); });
            }}>Close short</Button>
          )}
          {receivable && !receiving && <Button variant="primary" onClick={startReceive}>Receive…</Button>}
          {receiving && <Button onClick={() => setReceiving(null)}>Back</Button>}
          {receiving && (
            <Button variant="primary" disabled={receiveInvalid} loading={act.isPending} onClick={() => act.mutate(async () => {
              await api.post(`/transfers/${id}/receive`, { note: note || undefined, lines: receiveLines.filter((r) => r.quantity > 0) });
              setNote('');
              done('Receipt recorded – stock added');
            })}>Confirm receipt</Button>
          )}
        </div>
      </div>
    </Modal>
  );
}
