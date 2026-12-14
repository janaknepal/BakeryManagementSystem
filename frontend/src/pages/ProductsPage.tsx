import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';
import { fromMinor, money, qty, toMinor } from '../lib/format';
import { useDebounced, useOutletScope } from '../lib/hooks';
import type { Category, Product } from '../lib/types';
import { Badge, Button, Card, ErrorBox, PageHeader, SearchInput, SelectField, TextField } from '../components/ui';
import { DataTable } from '../components/DataTable';
import { Modal, useToast } from '../components/overlays';

export function ProductsPage() {
  const { isOwner, homeOutlet } = useAuth();
  const scope = useOutletScope();
  const stockOutlet = isOwner ? scope : homeOutlet?.id;
  const [q, setQ] = useState('');
  const dq = useDebounced(q);
  const [categoryId, setCategoryId] = useState('');
  const [editing, setEditing] = useState<Product | 'new' | null>(null);
  const [catOpen, setCatOpen] = useState(false);
  const cats = useQuery({ queryKey: ['categories'], queryFn: () => api.get<Category[]>('/categories') });
  const list = useQuery({ queryKey: ['products', 'list', stockOutlet, dq, categoryId, isOwner], queryFn: () => api.get<Product[]>('/products', { outletId: stockOutlet, q: dq, categoryId, includeInactive: isOwner }) });
  return (
    <div className="stack-lg">
      <PageHeader
        title="Products"
        subtitle={isOwner ? 'Items you sell. Prices apply at both outlets.' : 'Price list and stock at your outlet.'}
        actions={isOwner && <><Button onClick={() => setCatOpen(true)}>Categories</Button><Button variant="primary" onClick={() => setEditing('new')}>+ New product</Button></>}
      />
      <Card flush title={<div className="toolbar"><SelectField aria-label="Category" value={categoryId} onChange={(e) => setCategoryId(e.target.value)} options={[{ value: '', label: 'All categories' }, ...(cats.data ?? []).map((c) => ({ value: c.id, label: c.name }))]} /><SearchInput value={q} onChange={setQ} placeholder="Name, SKU or barcode…" /></div>}>
        <DataTable
          rows={list.data}
          loading={list.isLoading}
          error={list.error}
          onRetry={() => list.refetch()}
          rowKey={(p) => p.id}
          onRowClick={isOwner ? (p) => setEditing(p) : undefined}
          columns={[
            { key: 'name', header: 'Product', render: (p) => <><b>{p.name}</b>{!p.isActive && <> <Badge tone="">Inactive</Badge></>}<br /><span className="subtle mono">{p.sku}</span></>, sortValue: (p) => p.name },
            { key: 'cat', header: 'Category', render: (p) => p.categoryName, hideOnMobile: true, sortValue: (p) => p.categoryName },
            { key: 'price', header: 'Price', numeric: true, render: (p) => money(p.sellingPrice), sortValue: (p) => p.sellingPrice },
            { key: 'tax', header: 'Tax', numeric: true, render: (p) => (p.taxRateBp ? `${p.taxRateBp / 100}%` : '—'), hideOnMobile: true },
            ...(stockOutlet ? [{ key: 'stock', header: 'In stock', numeric: true, render: (p: Product) => (p.stock === null ? '—' : <span style={{ color: p.stock <= 0 ? 'var(--critical)' : undefined }}>{qty(p.stock, p.baseUnit)}</span>), sortValue: (p: Product) => p.stock }] : []),
          ]}
        />
      </Card>
      {editing && <ProductForm product={editing === 'new' ? null : editing} categories={cats.data ?? []} onClose={() => setEditing(null)} />}
      {catOpen && <CategoriesModal onClose={() => setCatOpen(false)} />}
    </div>
  );
}

function ProductForm({ product, categories, onClose }: { product: Product | null; categories: Category[]; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [f, setF] = useState({
    sku: product?.sku ?? '',
    name: product?.name ?? '',
    categoryId: product?.categoryId ?? categories[0]?.id ?? '',
    baseUnit: product?.baseUnit ?? 'PCS',
    price: product ? fromMinor(product.sellingPrice) : '',
    tax: product ? String(product.taxRateBp / 100) : '0',
    barcode: product?.barcode ?? '',
    imageUrl: product?.imageUrl ?? '',
    shelfLife: product?.shelfLifeHours ? String(product.shelfLifeHours) : '',
    isActive: product?.isActive ?? true,
  });
  const price = toMinor(f.price || 'x');
  const taxBp = Math.round(Number(f.tax) * 100);
  const img = f.imageUrl.trim();
  const badImage = !!img && !/^https:\/\/[^\s"'<>]+$/i.test(img) && !/^\/(?!\/)[^\s"'<>]*$/.test(img);
  const invalid = badImage || !f.sku || !f.name || !f.categoryId || Number.isNaN(price) || !Number.isInteger(taxBp) || taxBp < 0 || taxBp > 10000;
  const m = useMutation({
    mutationFn: () => {
      const body = { sku: f.sku, name: f.name, categoryId: f.categoryId, baseUnit: f.baseUnit, sellingPrice: price, taxRateBp: taxBp, barcode: f.barcode || undefined, imageUrl: f.imageUrl.trim(), shelfLifeHours: f.shelfLife ? Number(f.shelfLife) : undefined, isActive: f.isActive };
      return product ? api.patch(`/products/${product.id}`, body) : api.post('/products', body);
    },
    onSuccess: () => {
      toast(product ? 'Product updated' : 'Product created', 'success');
      void qc.invalidateQueries({ queryKey: ['products'] });
      onClose();
    },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!invalid) m.mutate();
  };
  return (
    <Modal title={product ? `Edit ${product.name}` : 'New product'} onClose={onClose} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" type="submit" form="product-form" disabled={invalid} loading={m.isPending}>Save</Button></>}>
      <form id="product-form" className="stack" onSubmit={submit}>
        {m.error && <ErrorBox error={m.error} />}
        <div className="form-grid">
          <TextField label="Name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} maxLength={120} autoFocus />
          <TextField label="SKU" value={f.sku} onChange={(e) => setF({ ...f, sku: e.target.value.toUpperCase() })} maxLength={40} hint="Letters, digits and dashes" />
          <SelectField label="Category" value={f.categoryId} onChange={(e) => setF({ ...f, categoryId: e.target.value })} options={categories.map((c) => ({ value: c.id, label: c.name }))} />
          <SelectField label="Sold by" value={f.baseUnit} onChange={(e) => setF({ ...f, baseUnit: e.target.value })} options={[{ value: 'PCS', label: 'Piece' }, { value: 'GRAM', label: 'Gram' }, { value: 'ML', label: 'Millilitre' }]} disabled={!!product} />
          <TextField label="Selling price" inputMode="decimal" value={f.price} onChange={(e) => setF({ ...f, price: e.target.value })} error={f.price && Number.isNaN(price) ? 'Enter an amount' : undefined} />
          <TextField label="Tax %" inputMode="decimal" value={f.tax} onChange={(e) => setF({ ...f, tax: e.target.value })} />
          <TextField label="Barcode" value={f.barcode} onChange={(e) => setF({ ...f, barcode: e.target.value })} maxLength={64} />
          <TextField
            label="Image URL (optional)"
            value={f.imageUrl}
            onChange={(e) => setF({ ...f, imageUrl: e.target.value })}
            maxLength={500}
            placeholder="https://…/photo.jpg"
            error={badImage ? 'Use an https:// link or a path starting with /' : undefined}
            hint="Shown on the POS tile. Leave empty for a lettered placeholder."
          />
          <TextField label="Shelf life (hours)" inputMode="numeric" value={f.shelfLife} onChange={(e) => setF({ ...f, shelfLife: e.target.value.replace(/\D/g, '') })} />
        </div>
        {product && <label className="row" style={{ gap: 6 }}><input type="checkbox" checked={f.isActive} onChange={(e) => setF({ ...f, isActive: e.target.checked })} /> Active (shown at the POS)</label>}
      </form>
    </Modal>
  );
}

function CategoriesModal({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const all = useQuery({ queryKey: ['categories', 'all'], queryFn: () => api.get<Category[]>('/categories', { includeInactive: true }) });
  const categories = all.data ?? [];
  const toast = useToast();
  const [name, setName] = useState('');
  const m = useMutation({
    mutationFn: (fn: () => Promise<unknown>) => fn(),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['categories'] }),
  });
  return (
    <Modal title="Categories" onClose={onClose}>
      <div className="stack">
        {m.error && <ErrorBox error={m.error} />}
        <form className="row" style={{ alignItems: 'flex-end' }} onSubmit={(e) => { e.preventDefault(); if (name.trim()) m.mutate(async () => { await api.post('/categories', { name }); setName(''); toast('Category added', 'success'); }); }}>
          <div className="grow"><TextField label="New category" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} /></div>
          <Button type="submit" variant="primary" disabled={!name.trim()} loading={m.isPending}>Add</Button>
        </form>
        <table className="table">
          <tbody>
            {categories.map((c) => (
              <tr key={c.id}>
                <td>{c.name}{!c.isActive && <> <Badge tone="">Inactive</Badge></>}</td>
                <td className="num">
                  <Button size="sm" variant="ghost" onClick={() => m.mutate(() => api.patch(`/categories/${c.id}`, { isActive: !c.isActive }))}>{c.isActive ? 'Deactivate' : 'Activate'}</Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Modal>
  );
}
