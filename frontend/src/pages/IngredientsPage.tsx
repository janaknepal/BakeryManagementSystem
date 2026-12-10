import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../lib/api';
import { dateTime, int, qty } from '../lib/format';
import { useDebounced } from '../lib/hooks';
import type { Ingredient, Product } from '../lib/types';
import { Badge, Button, Card, ErrorBox, PageHeader, SearchInput, Segmented, SelectField, TextField } from '../components/ui';
import { DataTable } from '../components/DataTable';
import { Modal, useToast } from '../components/overlays';

interface RecipeSummary { id: string; productItemId: string; productName: string; version: number; yieldQuantity: number; isActive: boolean; createdAt: string }
export interface RecipeDetail extends RecipeSummary { notes: string | null; lines: { id: string; ingredientItemId: string; name: string; baseUnit: string; quantity: number }[] }

export function IngredientsPage() {
  const [tab, setTab] = useState<'ingredients' | 'recipes'>('ingredients');
  return (
    <div className="stack-lg">
      <PageHeader title="Ingredients & recipes" subtitle="Recipes decide how much of each ingredient a production batch uses." />
      <Segmented label="Section" value={tab} onChange={setTab} options={[{ value: 'ingredients', label: 'Ingredients' }, { value: 'recipes', label: 'Recipes' }]} />
      {tab === 'ingredients' ? <IngredientsTab /> : <RecipesTab />}
    </div>
  );
}

function IngredientsTab() {
  const [q, setQ] = useState('');
  const dq = useDebounced(q);
  const [editing, setEditing] = useState<Ingredient | 'new' | null>(null);
  const list = useQuery({ queryKey: ['ingredients', 'list', dq], queryFn: () => api.get<Ingredient[]>('/ingredients', { q: dq, includeInactive: true }) });
  return (
    <Card flush title={<SearchInput value={q} onChange={setQ} placeholder="Name or SKU…" />} actions={<Button variant="primary" size="sm" onClick={() => setEditing('new')}>+ New ingredient</Button>}>
      <DataTable
        rows={list.data}
        loading={list.isLoading}
        error={list.error}
        onRetry={() => list.refetch()}
        rowKey={(i) => i.id}
        onRowClick={(i) => setEditing(i)}
        columns={[
          { key: 'name', header: 'Ingredient', render: (i) => <><b>{i.name}</b>{!i.isActive && <> <Badge tone="">Inactive</Badge></>}<br /><span className="subtle mono">{i.sku}</span></>, sortValue: (i) => i.name },
          { key: 'stock', header: 'Stock (all outlets)', numeric: true, render: (i) => <span style={{ color: i.totalStock <= i.reorderLevel ? 'var(--critical)' : undefined }}>{qty(i.totalStock, i.baseUnit)}</span>, sortValue: (i) => i.totalStock },
          { key: 'reorder', header: 'Reorder at', numeric: true, render: (i) => qty(i.reorderLevel, i.baseUnit), hideOnMobile: true },
          { key: 'per', header: 'Perishable', render: (i) => (i.isPerishable ? 'Yes' : 'No'), hideOnMobile: true },
        ]}
      />
      {editing && <IngredientForm ingredient={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
    </Card>
  );
}

function IngredientForm({ ingredient, onClose }: { ingredient: Ingredient | null; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [f, setF] = useState({
    sku: ingredient?.sku ?? '',
    name: ingredient?.name ?? '',
    baseUnit: ingredient?.baseUnit ?? 'GRAM',
    reorderLevel: String(ingredient?.reorderLevel ?? 0),
    isPerishable: ingredient?.isPerishable ?? false,
    isActive: ingredient?.isActive ?? true,
  });
  const m = useMutation({
    mutationFn: () => {
      const body = { sku: f.sku, name: f.name, baseUnit: f.baseUnit, reorderLevel: Number(f.reorderLevel || 0), isPerishable: f.isPerishable, isActive: f.isActive };
      return ingredient ? api.patch(`/ingredients/${ingredient.id}`, body) : api.post('/ingredients', body);
    },
    onSuccess: () => {
      toast('Ingredient saved', 'success');
      void qc.invalidateQueries({ queryKey: ['ingredients'] });
      onClose();
    },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (f.sku && f.name) m.mutate();
  };
  return (
    <Modal title={ingredient ? `Edit ${ingredient.name}` : 'New ingredient'} onClose={onClose} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" type="submit" form="ing-form" disabled={!f.sku || !f.name} loading={m.isPending}>Save</Button></>}>
      <form id="ing-form" className="stack" onSubmit={submit}>
        {m.error && <ErrorBox error={m.error} />}
        <div className="form-grid">
          <TextField label="Name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} maxLength={120} autoFocus />
          <TextField label="SKU" value={f.sku} onChange={(e) => setF({ ...f, sku: e.target.value.toUpperCase() })} maxLength={40} />
          <SelectField label="Measured in" value={f.baseUnit} disabled={!!ingredient} onChange={(e) => setF({ ...f, baseUnit: e.target.value })} options={[{ value: 'GRAM', label: 'Grams' }, { value: 'ML', label: 'Millilitres' }, { value: 'PCS', label: 'Pieces' }]} />
          <TextField label="Reorder level" inputMode="numeric" value={f.reorderLevel} onChange={(e) => setF({ ...f, reorderLevel: e.target.value.replace(/\D/g, '') })} hint={`In ${f.baseUnit === 'GRAM' ? 'grams' : f.baseUnit === 'ML' ? 'ml' : 'pieces'}`} />
        </div>
        <label className="row" style={{ gap: 6 }}><input type="checkbox" checked={f.isPerishable} onChange={(e) => setF({ ...f, isPerishable: e.target.checked })} /> Perishable</label>
        {ingredient && <label className="row" style={{ gap: 6 }}><input type="checkbox" checked={f.isActive} onChange={(e) => setF({ ...f, isActive: e.target.checked })} /> Active</label>}
      </form>
    </Modal>
  );
}

function RecipesTab() {
  const list = useQuery({ queryKey: ['recipes'], queryFn: () => api.get<RecipeSummary[]>('/recipes') });
  const [editing, setEditing] = useState<string | 'new' | null>(null);
  return (
    <Card flush title="Active recipes" actions={<Button variant="primary" size="sm" onClick={() => setEditing('new')}>+ New recipe</Button>}>
      <DataTable
        rows={list.data}
        loading={list.isLoading}
        error={list.error}
        onRetry={() => list.refetch()}
        rowKey={(r) => r.id}
        onRowClick={(r) => setEditing(r.id)}
        columns={[
          { key: 'p', header: 'Product', render: (r) => <b>{r.productName}</b>, sortValue: (r) => r.productName },
          { key: 'y', header: 'Batch yield', numeric: true, render: (r) => int(r.yieldQuantity) },
          { key: 'v', header: 'Version', numeric: true, render: (r) => `v${r.version}` },
          { key: 'c', header: 'Since', render: (r) => dateTime(r.createdAt), hideOnMobile: true },
        ]}
      />
      {editing && <RecipeEditor recipeId={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
    </Card>
  );
}


function RecipeEditor({ recipeId, onClose }: { recipeId: string | null; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const existing = useQuery({ queryKey: ['recipe', recipeId], queryFn: () => api.get<RecipeDetail>(`/recipes/${recipeId}`), enabled: !!recipeId });
  const products = useQuery({ queryKey: ['products', 'catalogue'], queryFn: () => api.get<Product[]>('/products') });
  const ingredients = useQuery({ queryKey: ['ingredients'], queryFn: () => api.get<Ingredient[]>('/ingredients') });
  const [draft, setDraft] = useState<{ productItemId: string; yieldQuantity: string; notes: string; lines: { ingredientItemId: string; quantity: string }[] } | null>(null);
  const loaded = existing.data;
  const d = draft ?? (loaded
    ? { productItemId: loaded.productItemId, yieldQuantity: String(loaded.yieldQuantity), notes: loaded.notes ?? '', lines: loaded.lines.map((l) => ({ ingredientItemId: l.ingredientItemId, quantity: String(l.quantity) })) }
    : { productItemId: '', yieldQuantity: '', notes: '', lines: [{ ingredientItemId: '', quantity: '' }] });
  const set = (patch: Partial<typeof d>) => setDraft({ ...d, ...patch });
  const setLine = (i: number, patch: Partial<(typeof d.lines)[number]>) => set({ lines: d.lines.map((l, j) => (j === i ? { ...l, ...patch } : l)) });
  const dupes = new Set(d.lines.map((l) => l.ingredientItemId)).size !== d.lines.length;
  const invalid = !d.productItemId || !(Number(d.yieldQuantity) > 0) || dupes || d.lines.some((l) => !l.ingredientItemId || !(Number(l.quantity) > 0));
  const m = useMutation({
    mutationFn: () => api.post('/recipes', { productItemId: d.productItemId, yieldQuantity: Number(d.yieldQuantity), notes: d.notes || undefined, lines: d.lines.map((l) => ({ ingredientItemId: l.ingredientItemId, quantity: Number(l.quantity) })) }),
    onSuccess: () => {
      toast(recipeId ? 'New recipe version saved' : 'Recipe saved', 'success');
      void qc.invalidateQueries({ queryKey: ['recipes'] });
      void qc.invalidateQueries({ queryKey: ['recipe'] });
      onClose();
    },
  });
  const unit = (id: string) => ingredients.data?.find((x) => x.id === id)?.baseUnit;
  if (recipeId && !loaded) return <Modal title="Recipe" onClose={onClose}>{existing.error ? <ErrorBox error={existing.error} /> : null}</Modal>;
  return (
    <Modal wide title={loaded ? `${loaded.productName} · recipe v${loaded.version}` : 'New recipe'} onClose={onClose} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" disabled={invalid} loading={m.isPending} onClick={() => m.mutate()}>{recipeId ? 'Save as new version' : 'Save recipe'}</Button></>}>
      <div className="stack">
        {m.error && <ErrorBox error={m.error} />}
        {recipeId && <div className="alert alert-info">Saving creates a new version. Past production keeps the version it used.</div>}
        <div className="form-grid">
          <SelectField label="Product" value={d.productItemId} disabled={!!recipeId} placeholder="Choose…" onChange={(e) => set({ productItemId: e.target.value })} options={(products.data ?? []).map((p) => ({ value: p.id, label: p.name }))} />
          <TextField label="One batch makes (units)" inputMode="numeric" value={d.yieldQuantity} onChange={(e) => set({ yieldQuantity: e.target.value.replace(/\D/g, '') })} />
        </div>
        <b>Ingredients per batch</b>
        {d.lines.map((l, i) => (
          <div key={i} className="row" style={{ alignItems: 'flex-end' }}>
            <div className="grow"><SelectField aria-label="Ingredient" value={l.ingredientItemId} placeholder="Choose…" onChange={(e) => setLine(i, { ingredientItemId: e.target.value })} options={(ingredients.data ?? []).map((x) => ({ value: x.id, label: x.name }))} /></div>
            <div style={{ width: 150 }}><TextField aria-label="Quantity" inputMode="numeric" value={l.quantity} placeholder="Qty" onChange={(e) => setLine(i, { quantity: e.target.value.replace(/\D/g, '') })} hint={unit(l.ingredientItemId)?.toLowerCase()} /></div>
            <Button variant="ghost" aria-label="Remove ingredient" disabled={d.lines.length === 1} onClick={() => set({ lines: d.lines.filter((_, j) => j !== i) })}>✕</Button>
          </div>
        ))}
        {dupes && <div className="alert alert-warning">Each ingredient can appear only once.</div>}
        <div><Button size="sm" onClick={() => set({ lines: [...d.lines, { ingredientItemId: '', quantity: '' }] })}>+ Add ingredient</Button></div>
        <TextField label="Notes" value={d.notes} onChange={(e) => set({ notes: e.target.value })} maxLength={255} />
      </div>
    </Modal>
  );
}
