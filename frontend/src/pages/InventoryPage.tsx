import { useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';
import { dateTime, money, qty, titleCase, toMinor } from '../lib/format';
import { useDebounced, useOutletScope } from '../lib/hooks';
import type { Balance, Ingredient } from '../lib/types';
import { Badge, Button, Card, ErrorBox, PageHeader, SearchInput, Segmented, SelectField, StatCard, TextField } from '../components/ui';
import { DataTable } from '../components/DataTable';
import { Modal, useToast } from '../components/overlays';

interface Movement { id: number; outletCode: string; itemName: string; baseUnit: string; movementType: string; quantityDelta: number; balanceAfter: number; note: string | null; createdBy: string; createdAt: string }
interface Adjustment { id: string; outletCode: string; itemName: string; baseUnit: string; quantityDelta: number; reason: string; note: string | null; createdBy: string; createdAt: string }
interface Reconciliation { consistent: boolean; mismatches: { outletId: string; itemId: string; balance: number; ledgerTotal: number }[]; inTransit: unknown[]; checkedAt: string }

const LOSS_REASONS = ['DAMAGED', 'EXPIRED', 'THEFT_LOSS', 'SAMPLE', 'OTHER'];
const OWNER_REASONS = ['OPENING_BALANCE', 'COUNT_CORRECTION', ...LOSS_REASONS];
type Tab = 'stock' | 'adjustments' | 'movements' | 'purchases';

export function InventoryPage() {
  const { isOwner } = useAuth();
  const [params, setParams] = useSearchParams();
  const [tab, setTab] = useState<Tab>('stock');
  const tabs: { value: Tab; label: string }[] = [
    { value: 'stock', label: 'Stock on hand' },
    { value: 'adjustments', label: 'Wastage & adjustments' },
    ...(isOwner ? [{ value: 'movements' as Tab, label: 'Ledger' }, { value: 'purchases' as Tab, label: 'Purchases' }] : []),
  ];
  return (
    <div className="stack-lg">
      <PageHeader title="Inventory" subtitle="Each outlet's stock is kept separately. Every change is recorded in the stock ledger." />
      <Segmented label="Inventory section" value={tab} onChange={setTab} options={tabs} />
      {tab === 'stock' && <StockTab lowOnly={params.get('lowOnly') === '1'} setLowOnly={(v) => { const n = new URLSearchParams(params); if (v) n.set('lowOnly', '1'); else n.delete('lowOnly'); setParams(n, { replace: true }); }} />}
      {tab === 'adjustments' && <AdjustmentsTab />}
      {tab === 'movements' && isOwner && <MovementsTab />}
      {tab === 'purchases' && isOwner && <PurchasesTab />}
    </div>
  );
}

function StockTab({ lowOnly, setLowOnly }: { lowOnly: boolean; setLowOnly: (v: boolean) => void }) {
  const { isOwner } = useAuth();
  const scope = useOutletScope();
  const [itemType, setItemType] = useState<'' | 'PRODUCT' | 'INGREDIENT'>('');
  const [q, setQ] = useState('');
  const dq = useDebounced(q);
  const [action, setAction] = useState<{ kind: 'adjust' | 'count'; row: Balance } | null>(null);
  const list = useQuery({ queryKey: ['balances', scope, itemType, dq, lowOnly], queryFn: () => api.get<Balance[]>('/inventory/balances', { outletId: scope, itemType, q: dq, lowOnly }) });
  const rows = list.data ?? [];
  const low = rows.filter((r) => r.status !== 'OK').length;
  const value = rows.reduce((t, r) => t + (r.sellingPrice ?? 0) * Math.max(r.quantity, 0), 0);
  return (
    <>
      <div className="stats">
        <StatCard label="Items listed" value={rows.length} />
        <StatCard label="Low or out" value={low} sub={low ? 'Needs attention' : 'All good'} />
        <StatCard label="Products at retail value" value={money(value)} />
      </div>
      <Card
        flush
        title={
          <div className="toolbar">
            {isOwner && <Segmented label="Item type" value={itemType} onChange={setItemType} options={[{ value: '', label: 'All' }, { value: 'PRODUCT', label: 'Products' }, { value: 'INGREDIENT', label: 'Ingredients' }]} />}
            <label className="row" style={{ gap: 6 }}><input type="checkbox" checked={lowOnly} onChange={(e) => setLowOnly(e.target.checked)} /> Low stock only</label>
            <SearchInput value={q} onChange={setQ} placeholder="Name or SKU…" />
          </div>
        }
      >
        <DataTable
          rows={list.data}
          loading={list.isLoading}
          error={list.error}
          onRetry={() => list.refetch()}
          rowKey={(r) => `${r.outletId}:${r.itemId}`}
          columns={[
            { key: 'name', header: 'Item', render: (r) => <><b>{r.name}</b><br /><span className="subtle mono">{r.sku}</span></>, sortValue: (r) => r.name },
            { key: 'outlet', header: 'Outlet', render: (r) => r.outletName, hideOnMobile: true, sortValue: (r) => r.outletCode },
            { key: 'type', header: 'Type', render: (r) => titleCase(r.itemType), hideOnMobile: true },
            { key: 'qty', header: 'On hand', numeric: true, render: (r) => qty(r.quantity, r.baseUnit), sortValue: (r) => r.quantity },
            { key: 'reorder', header: 'Reorder at', numeric: true, hideOnMobile: true, render: (r) => (r.reorderLevel ? qty(r.reorderLevel, r.baseUnit) : '—') },
            { key: 'status', header: 'Status', render: (r) => <Badge status={r.status === 'OK' ? 'OK' : r.status} tone={r.status === 'OK' ? 'good' : r.status === 'LOW' ? 'warning' : 'critical'}>{r.status === 'OK' ? 'OK' : r.status === 'LOW' ? 'Low' : 'Out'}</Badge> },
            {
              key: 'act',
              header: '',
              render: (r) => (
                <div className="row" style={{ gap: 4, justifyContent: 'flex-end' }}>
                  <Button size="sm" onClick={() => setAction({ kind: 'adjust', row: r })}>{isOwner ? 'Adjust' : 'Record wastage'}</Button>
                  {isOwner && <Button size="sm" variant="ghost" onClick={() => setAction({ kind: 'count', row: r })}>Count</Button>}
                </div>
              ),
            },
          ]}
        />
      </Card>
      {action?.kind === 'adjust' && <AdjustModal row={action.row} onClose={() => setAction(null)} />}
      {action?.kind === 'count' && <CountModal row={action.row} onClose={() => setAction(null)} />}
    </>
  );
}

function useInvalidateStock() {
  const qc = useQueryClient();
  return () => {
    for (const k of ['balances', 'adjustments', 'movements', 'products', 'report']) void qc.invalidateQueries({ queryKey: [k] });
  };
}

function AdjustModal({ row, onClose }: { row: Balance; onClose: () => void }) {
  const { isOwner } = useAuth();
  const toast = useToast();
  const invalidate = useInvalidateStock();
  const [direction, setDirection] = useState<'out' | 'in'>('out');
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('DAMAGED');
  const [note, setNote] = useState('');
  const n = Number(amount);
  const delta = direction === 'out' ? -n : n;
  const needsNote = ['OTHER', 'THEFT_LOSS', 'COUNT_CORRECTION'].includes(reason);
  const invalid = !Number.isInteger(n) || n <= 0 || (direction === 'out' && n > row.quantity) || (needsNote && note.trim().length < 3);
  const m = useMutation({
    mutationFn: () => api.post('/inventory/adjustments', { outletId: row.outletId, itemId: row.itemId, quantityDelta: delta, reason, note: note || undefined }),
    onSuccess: () => {
      toast('Stock adjusted', 'success');
      invalidate();
      onClose();
    },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!invalid) m.mutate();
  };
  const reasons = (isOwner ? OWNER_REASONS : LOSS_REASONS).filter((r) => direction === 'out' || ['OPENING_BALANCE', 'COUNT_CORRECTION', 'OTHER'].includes(r));
  return (
    <Modal title={`${isOwner ? 'Adjust' : 'Record wastage'} · ${row.name}`} onClose={onClose} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" type="submit" form="adj-form" disabled={invalid} loading={m.isPending}>Save</Button></>}>
      <form id="adj-form" className="stack" onSubmit={submit}>
        {m.error && <ErrorBox error={m.error} />}
        <div className="muted">{row.outletName} · on hand {qty(row.quantity, row.baseUnit)}</div>
        {isOwner && <Segmented label="Direction" value={direction} onChange={(d) => { setDirection(d); setReason(d === 'out' ? 'DAMAGED' : 'COUNT_CORRECTION'); }} options={[{ value: 'out', label: 'Remove stock' }, { value: 'in', label: 'Add stock' }]} />}
        <div className="form-grid">
          <TextField label={`Quantity (${row.baseUnit === 'PCS' ? 'pieces' : row.baseUnit === 'GRAM' ? 'grams' : 'ml'})`} inputMode="numeric" value={amount} onChange={(e) => setAmount(e.target.value.replace(/\D/g, ''))} autoFocus error={direction === 'out' && n > row.quantity ? 'More than on hand' : undefined} />
          <SelectField label="Reason" value={reason} onChange={(e) => setReason(e.target.value)} options={reasons.map((r) => ({ value: r, label: titleCase(r) }))} />
        </div>
        <TextField label={needsNote ? 'Note (required)' : 'Note'} value={note} onChange={(e) => setNote(e.target.value)} maxLength={255} />
      </form>
    </Modal>
  );
}

function CountModal({ row, onClose }: { row: Balance; onClose: () => void }) {
  const toast = useToast();
  const invalidate = useInvalidateStock();
  const [counted, setCounted] = useState('');
  const [note, setNote] = useState('');
  const n = Number(counted);
  const m = useMutation({
    mutationFn: () => api.post<{ variance: number }>('/inventory/counts', { outletId: row.outletId, itemId: row.itemId, countedQuantity: n, note: note || undefined }),
    onSuccess: (r) => {
      toast(r.variance === 0 ? 'Count matches the system' : `Variance of ${qty(r.variance, row.baseUnit)} recorded`, r.variance === 0 ? 'success' : 'info');
      invalidate();
      onClose();
    },
  });
  return (
    <Modal title={`Physical count · ${row.name}`} onClose={onClose} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" disabled={counted === '' || !Number.isInteger(n)} loading={m.isPending} onClick={() => m.mutate()}>Save count</Button></>}>
      <div className="stack">
        {m.error && <ErrorBox error={m.error} />}
        <div className="muted">{row.outletName} · system says {qty(row.quantity, row.baseUnit)}. Any difference is posted as a count correction.</div>
        <TextField label="Counted quantity" inputMode="numeric" value={counted} onChange={(e) => setCounted(e.target.value.replace(/\D/g, ''))} autoFocus hint={counted !== '' ? `Variance: ${n - row.quantity}` : undefined} />
        <TextField label="Note" value={note} onChange={(e) => setNote(e.target.value)} maxLength={255} />
      </div>
    </Modal>
  );
}

function AdjustmentsTab() {
  const scope = useOutletScope();
  const list = useQuery({ queryKey: ['adjustments', scope], queryFn: () => api.get<Adjustment[]>('/inventory/adjustments', { outletId: scope, limit: 200 }) });
  return (
    <Card flush title="Recent adjustments">
      <DataTable
        rows={list.data}
        loading={list.isLoading}
        error={list.error}
        onRetry={() => list.refetch()}
        rowKey={(r) => r.id}
        columns={[
          { key: 'when', header: 'When', render: (r) => dateTime(r.createdAt), sortValue: (r) => r.createdAt },
          { key: 'outlet', header: 'Outlet', render: (r) => r.outletCode, hideOnMobile: true },
          { key: 'item', header: 'Item', render: (r) => r.itemName },
          { key: 'qty', header: 'Change', numeric: true, render: (r) => <span style={{ color: r.quantityDelta < 0 ? 'var(--critical)' : 'var(--good)' }}>{r.quantityDelta > 0 ? '+' : ''}{qty(r.quantityDelta, r.baseUnit)}</span> },
          { key: 'reason', header: 'Reason', render: (r) => titleCase(r.reason) },
          { key: 'note', header: 'Note', render: (r) => r.note ?? '—', hideOnMobile: true },
          { key: 'by', header: 'By', render: (r) => r.createdBy, hideOnMobile: true },
        ]}
      />
    </Card>
  );
}

function MovementsTab() {
  const scope = useOutletScope();
  const list = useQuery({ queryKey: ['movements', scope], queryFn: () => api.get<Movement[]>('/inventory/movements', { outletId: scope, limit: 200 }) });
  const rec = useQuery({ queryKey: ['reconciliation'], queryFn: () => api.get<Reconciliation>('/inventory/reconciliation'), enabled: false });
  return (
    <div className="stack">
      <Card title="Ledger check" actions={<Button size="sm" loading={rec.isFetching} onClick={() => rec.refetch()}>Run check</Button>}>
        {rec.error ? <ErrorBox error={rec.error} /> : !rec.data ? (
          <span className="muted">Compares every stock balance with the sum of its ledger entries.</span>
        ) : rec.data.consistent ? (
          <div className="alert alert-good">✓ All balances match the ledger (checked {dateTime(rec.data.checkedAt)}).</div>
        ) : (
          <div className="alert alert-critical">⚠ {rec.data.mismatches.length} balance(s) differ from the ledger. Contact support before making further changes.</div>
        )}
      </Card>
      <Card flush title="Stock ledger (latest 200)">
        <DataTable
          rows={list.data}
          loading={list.isLoading}
          error={list.error}
          onRetry={() => list.refetch()}
          rowKey={(r) => String(r.id)}
          columns={[
            { key: 'when', header: 'When', render: (r) => dateTime(r.createdAt) },
            { key: 'outlet', header: 'Outlet', render: (r) => r.outletCode, hideOnMobile: true },
            { key: 'item', header: 'Item', render: (r) => r.itemName },
            { key: 'type', header: 'Type', render: (r) => titleCase(r.movementType) },
            { key: 'delta', header: 'Change', numeric: true, render: (r) => `${r.quantityDelta > 0 ? '+' : ''}${qty(r.quantityDelta, r.baseUnit)}` },
            { key: 'after', header: 'Balance', numeric: true, render: (r) => qty(r.balanceAfter, r.baseUnit), hideOnMobile: true },
            { key: 'by', header: 'By', render: (r) => r.createdBy, hideOnMobile: true },
          ]}
        />
      </Card>
    </div>
  );
}

interface Purchase { id: string; purchaseNo: string; outletId: string; supplierName: string; invoiceRef: string | null; totalCost: number; createdAt: string }

function PurchasesTab() {
  const scope = useOutletScope();
  const { outletName } = useAuth();
  const [open, setOpen] = useState(false);
  const list = useQuery({ queryKey: ['purchases', scope], queryFn: () => api.get<Purchase[]>('/purchases', { outletId: scope, limit: 200 }) });
  return (
    <Card flush title="Ingredient purchases" actions={<Button size="sm" variant="primary" onClick={() => setOpen(true)}>+ Record purchase</Button>}>
      <DataTable
        rows={list.data}
        loading={list.isLoading}
        error={list.error}
        onRetry={() => list.refetch()}
        rowKey={(r) => r.id}
        columns={[
          { key: 'no', header: 'No', render: (r) => <span className="mono">{r.purchaseNo}</span> },
          { key: 'when', header: 'When', render: (r) => dateTime(r.createdAt), sortValue: (r) => r.createdAt },
          { key: 'outlet', header: 'Outlet', render: (r) => outletName(r.outletId), hideOnMobile: true },
          { key: 'sup', header: 'Supplier', render: (r) => r.supplierName },
          { key: 'inv', header: 'Invoice', render: (r) => r.invoiceRef ?? '—', hideOnMobile: true },
          { key: 'cost', header: 'Cost', numeric: true, render: (r) => money(r.totalCost), sortValue: (r) => r.totalCost },
        ]}
      />
      {open && <PurchaseModal onClose={() => setOpen(false)} />}
    </Card>
  );
}

function PurchaseModal({ onClose }: { onClose: () => void }) {
  const { me, homeOutlet } = useAuth();
  const toast = useToast();
  const qc = useQueryClient();
  const invalidate = useInvalidateStock();
  const ingredients = useQuery({ queryKey: ['ingredients'], queryFn: () => api.get<Ingredient[]>('/ingredients') });
  const [outletId, setOutletId] = useState(homeOutlet?.id ?? '');
  const [supplier, setSupplier] = useState('');
  const [invoice, setInvoice] = useState('');
  const [lines, setLines] = useState([{ itemId: '', quantity: '', cost: '' }]);
  const parsed = lines.map((l) => ({ itemId: l.itemId, quantity: Number(l.quantity), lineCost: toMinor(l.cost || '0') }));
  const invalid = !supplier.trim() || parsed.some((l) => !l.itemId || !Number.isInteger(l.quantity) || l.quantity <= 0 || Number.isNaN(l.lineCost));
  const m = useMutation({
    mutationFn: () => api.post('/purchases', { outletId, supplierName: supplier, invoiceRef: invoice || undefined, lines: parsed }),
    onSuccess: () => {
      toast('Purchase recorded and stock added', 'success');
      invalidate();
      void qc.invalidateQueries({ queryKey: ['purchases'] });
      void qc.invalidateQueries({ queryKey: ['ingredients'] });
      onClose();
    },
  });
  const set = (i: number, patch: Partial<(typeof lines)[number]>) => setLines(lines.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  const unit = (id: string) => ingredients.data?.find((x) => x.id === id)?.baseUnit ?? '';
  return (
    <Modal wide title="Record purchase" onClose={onClose} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" disabled={invalid} loading={m.isPending} onClick={() => m.mutate()}>Save purchase</Button></>}>
      <div className="stack">
        {m.error && <ErrorBox error={m.error} />}
        <div className="form-grid">
          <SelectField label="Received at" value={outletId} onChange={(e) => setOutletId(e.target.value)} options={(me?.outlets ?? []).map((o) => ({ value: o.id, label: o.name }))} />
          <TextField label="Supplier" value={supplier} onChange={(e) => setSupplier(e.target.value)} maxLength={120} />
          <TextField label="Invoice ref" value={invoice} onChange={(e) => setInvoice(e.target.value)} maxLength={60} />
        </div>
        {lines.map((l, i) => (
          <div key={i} className="row" style={{ alignItems: 'flex-end' }}>
            <div className="grow"><SelectField label={i === 0 ? 'Ingredient' : undefined} value={l.itemId} placeholder="Choose…" onChange={(e) => set(i, { itemId: e.target.value })} options={(ingredients.data ?? []).filter((x) => x.isActive).map((x) => ({ value: x.id, label: `${x.name} (${x.baseUnit.toLowerCase()})` }))} /></div>
            <div style={{ width: 130 }}><TextField label={i === 0 ? 'Quantity' : undefined} inputMode="numeric" value={l.quantity} onChange={(e) => set(i, { quantity: e.target.value.replace(/\D/g, '') })} hint={unit(l.itemId) ? unit(l.itemId).toLowerCase() : undefined} /></div>
            <div style={{ width: 130 }}><TextField label={i === 0 ? 'Line cost' : undefined} inputMode="decimal" value={l.cost} onChange={(e) => set(i, { cost: e.target.value })} /></div>
            <Button variant="ghost" aria-label="Remove line" disabled={lines.length === 1} onClick={() => setLines(lines.filter((_, j) => j !== i))}>✕</Button>
          </div>
        ))}
        <div><Button size="sm" onClick={() => setLines([...lines, { itemId: '', quantity: '', cost: '' }])}>+ Add line</Button></div>
      </div>
    </Modal>
  );
}
