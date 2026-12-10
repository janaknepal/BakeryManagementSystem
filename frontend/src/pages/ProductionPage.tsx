import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';
import { dateTime, int, qty, todayISO } from '../lib/format';
import type { Balance, Product } from '../lib/types';
import { Button, Card, ErrorBox, PageHeader, SelectField, StatCard, TextField } from '../components/ui';
import { DataTable } from '../components/DataTable';
import { Modal, useToast } from '../components/overlays';
import type { RecipeDetail } from './IngredientsPage';

interface Batch { id: string; batchNo: string; outletCode: string; productName: string; plannedQuantity: number | null; producedQuantity: number; notes: string | null; producedBy: string; producedAt: string; ingredientLines: number }
interface BatchDetail { id: string; batchNo: string; productName: string; producedQuantity: number; producedAt: string; notes: string | null; consumption: { ingredientItemId: string; name: string; baseUnit: string; quantity: number }[] }

/** Same rule as the server: ingredient use scales with output and is rounded up. */
const scale = (lineQty: number, yieldQty: number, produced: number) => Math.ceil((lineQty * produced) / yieldQty);

export function ProductionPage() {
  const [day, setDay] = useState(todayISO());
  const [recording, setRecording] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const from = new Date(`${day}T00:00:00`);
  const to = new Date(from.getTime() + 86_400_000);
  const list = useQuery({ queryKey: ['batches', day], queryFn: () => api.get<Batch[]>('/production-batches', { from: from.toISOString(), to: to.toISOString(), limit: 200 }) });
  const rows = list.data ?? [];
  return (
    <div className="stack-lg">
      <PageHeader title="Production" subtitle="Record what the kitchen baked. Ingredients are deducted from Main stock by recipe." actions={<Button variant="primary" onClick={() => setRecording(true)}>+ Record batch</Button>} />
      <div className="stats">
        <StatCard accent label="Units produced" value={int(rows.reduce((t, b) => t + b.producedQuantity, 0))} sub={day === todayISO() ? 'Today' : day} />
        <StatCard label="Batches" value={rows.length} />
        <StatCard label="Products made" value={new Set(rows.map((b) => b.productName)).size} />
      </div>
      <Card flush title={<input className="input" type="date" value={day} max={todayISO()} onChange={(e) => setDay(e.target.value || todayISO())} aria-label="Day" style={{ width: 'auto' }} />}>
        <DataTable
          rows={list.data}
          loading={list.isLoading}
          error={list.error}
          onRetry={() => list.refetch()}
          rowKey={(b) => b.id}
          onRowClick={(b) => setOpen(b.id)}
          columns={[
            { key: 'no', header: 'Batch', render: (b) => <span className="mono">{b.batchNo}</span> },
            { key: 'time', header: 'Time', render: (b) => dateTime(b.producedAt), sortValue: (b) => b.producedAt },
            { key: 'p', header: 'Product', render: (b) => <b>{b.productName}</b>, sortValue: (b) => b.productName },
            { key: 'q', header: 'Produced', numeric: true, render: (b) => <>{int(b.producedQuantity)}{b.plannedQuantity && b.plannedQuantity !== b.producedQuantity ? <span className="subtle"> / {int(b.plannedQuantity)} planned</span> : null}</>, sortValue: (b) => b.producedQuantity },
            { key: 'by', header: 'By', render: (b) => b.producedBy, hideOnMobile: true },
          ]}
        />
      </Card>
      {recording && <RecordBatch onClose={() => setRecording(false)} />}
      {open && <BatchModal id={open} onClose={() => setOpen(null)} />}
    </div>
  );
}

function RecordBatch({ onClose }: { onClose: () => void }) {
  const { homeOutlet } = useAuth();
  const qc = useQueryClient();
  const toast = useToast();
  const products = useQuery({ queryKey: ['products', 'catalogue'], queryFn: () => api.get<Product[]>('/products') });
  const [productId, setProductId] = useState('');
  const [produced, setProduced] = useState('');
  const [planned, setPlanned] = useState('');
  const [notes, setNotes] = useState('');
  const [overrides, setOverrides] = useState<Record<string, string>>({});
  const recipes = useQuery({ queryKey: ['recipes', productId], queryFn: () => api.get<{ id: string; isActive: boolean }[]>('/recipes', { productItemId: productId }), enabled: !!productId });
  const activeId = recipes.data?.find((r) => r.isActive)?.id;
  const recipe = useQuery({ queryKey: ['recipe', activeId], queryFn: () => api.get<RecipeDetail>(`/recipes/${activeId}`), enabled: !!activeId });
  const stock = useQuery({ queryKey: ['balances', homeOutlet?.id, 'INGREDIENT'], queryFn: () => api.get<Balance[]>('/inventory/balances', { outletId: homeOutlet?.id, itemType: 'INGREDIENT' }), enabled: !!homeOutlet });
  const n = Number(produced);
  const preview = useMemo(() => {
    if (!recipe.data || !(n > 0)) return [];
    return recipe.data.lines.map((l) => {
      const expected = scale(l.quantity, recipe.data!.yieldQuantity, n);
      const used = overrides[l.ingredientItemId] !== undefined && overrides[l.ingredientItemId] !== '' ? Number(overrides[l.ingredientItemId]) : expected;
      const onHand = stock.data?.find((b) => b.itemId === l.ingredientItemId)?.quantity ?? 0;
      return { ...l, expected, used, onHand, short: used > onHand };
    });
  }, [recipe.data, n, overrides, stock.data]);
  const noRecipe = !!productId && recipes.isSuccess && !activeId;
  const invalid = !productId || !Number.isInteger(n) || n <= 0 || noRecipe || preview.some((p) => p.short);
  const m = useMutation({
    mutationFn: () =>
      api.post('/production-batches', {
        outletId: homeOutlet!.id,
        productItemId: productId,
        producedQuantity: n,
        plannedQuantity: planned ? Number(planned) : undefined,
        notes: notes || undefined,
        consumptionOverrides: preview.filter((p) => p.used !== p.expected).map((p) => ({ ingredientItemId: p.ingredientItemId, quantity: p.used })),
      }),
    onSuccess: () => {
      toast('Batch recorded – stock updated', 'success');
      for (const k of ['batches', 'balances', 'products', 'report', 'ingredients']) void qc.invalidateQueries({ queryKey: [k] });
      onClose();
    },
  });
  return (
    <Modal wide title={`Record production at ${homeOutlet?.name ?? 'Main'}`} onClose={onClose} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" disabled={invalid} loading={m.isPending} onClick={() => m.mutate()}>Record batch</Button></>}>
      <div className="stack">
        {m.error && <ErrorBox error={m.error} />}
        <div className="form-grid">
          <SelectField label="Product" value={productId} placeholder="Choose…" onChange={(e) => { setProductId(e.target.value); setOverrides({}); }} options={(products.data ?? []).map((p) => ({ value: p.id, label: p.name }))} />
          <TextField label="Units produced" inputMode="numeric" value={produced} onChange={(e) => setProduced(e.target.value.replace(/\D/g, ''))} />
          <TextField label="Units planned (optional)" inputMode="numeric" value={planned} onChange={(e) => setPlanned(e.target.value.replace(/\D/g, ''))} />
        </div>
        {noRecipe && <div className="alert alert-warning">This product has no active recipe. Add one under Ingredients &amp; recipes first.</div>}
        {preview.length > 0 && (
          <div className="table-wrap">
            <table className="table">
              <caption className="subtle" style={{ textAlign: 'left' }}>Ingredients to deduct (recipe v{recipe.data?.version}, batch of {recipe.data?.yieldQuantity}). Edit a quantity if the kitchen used a different amount.</caption>
              <thead><tr><th>Ingredient</th><th className="num">By recipe</th><th className="num">Actually used</th><th className="num">On hand</th></tr></thead>
              <tbody>
                {preview.map((p) => (
                  <tr key={p.ingredientItemId}>
                    <td>{p.name}</td>
                    <td className="num">{qty(p.expected, p.baseUnit)}</td>
                    <td className="num"><input className="input" style={{ width: 110, textAlign: 'right' }} inputMode="numeric" aria-label={`${p.name} used`} value={overrides[p.ingredientItemId] ?? String(p.expected)} onChange={(e) => setOverrides({ ...overrides, [p.ingredientItemId]: e.target.value.replace(/\D/g, '') })} /></td>
                    <td className="num" style={{ color: p.short ? 'var(--critical)' : undefined }}>{qty(p.onHand, p.baseUnit)}{p.short ? ' – not enough' : ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <TextField label="Notes" value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={255} />
      </div>
    </Modal>
  );
}

function BatchModal({ id, onClose }: { id: string; onClose: () => void }) {
  const q = useQuery({ queryKey: ['batch', id], queryFn: () => api.get<BatchDetail>(`/production-batches/${id}`) });
  const b = q.data;
  return (
    <Modal title={b ? `${b.batchNo} · ${b.productName}` : 'Batch'} onClose={onClose}>
      {q.error ? <ErrorBox error={q.error} /> : b && (
        <div className="stack">
          <div className="muted">{int(b.producedQuantity)} units · {dateTime(b.producedAt)}{b.notes ? ` · ${b.notes}` : ''}</div>
          <table className="table">
            <thead><tr><th>Ingredient used</th><th className="num">Quantity</th></tr></thead>
            <tbody>{b.consumption.map((c) => <tr key={c.ingredientItemId}><td>{c.name}</td><td className="num">{qty(c.quantity, c.baseUnit)}</td></tr>)}</tbody>
          </table>
        </div>
      )}
    </Modal>
  );
}
