import { useMemo, useReducer, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError, newClientRef } from '../lib/api';
import { useAuth } from '../lib/auth';
import { cartReducer, cartTotals, overStock, quickCash, type CartProduct } from '../lib/cart';
import { fromMinor, money, toMinor } from '../lib/format';
import type { Category, Customer, PaymentMethod, Product, SaleDetail } from '../lib/types';
import { Badge, Button, EmptyState, ErrorBox, SearchInput, Spinner, TextField } from '../components/ui';
import { Modal, useConfirm, useToast } from '../components/overlays';
import { ReceiptModal } from '../components/Receipt';
import { CustomerPicker } from './CustomersPage';
import { PAYMENT_METHODS, referenceError } from '../lib/payments';


export function PosPage() {
  const { isOwner, viewOutletId, homeOutlet, me } = useAuth();
  const [ownerOutlet, setOwnerOutlet] = useState<string>(viewOutletId || homeOutlet?.id || '');
  const outletId = isOwner ? ownerOutlet : homeOutlet?.id ?? '';
  const qc = useQueryClient();
  const toast = useToast();
  const confirm = useConfirm();

  const [category, setCategory] = useState('');
  const [search, setSearch] = useState('');
  const [lines, dispatch] = useReducer(cartReducer, []);
  const [customer, setCustomer] = useState<Customer | null>(null);
  const [payOpen, setPayOpen] = useState(false);
  const [receipt, setReceipt] = useState<SaleDetail | null>(null);
  const [discountFor, setDiscountFor] = useState<string | null>(null);
  const clientRef = useRef<string>(newClientRef());

  const categories = useQuery({ queryKey: ['categories'], queryFn: () => api.get<Category[]>('/categories') });
  const products = useQuery({ queryKey: ['products', 'pos', outletId], queryFn: () => api.get<Product[]>('/products', { outletId }), enabled: !!outletId, refetchInterval: 60_000 });

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (products.data ?? []).filter((p) => (!category || p.categoryId === category) && (!q || p.name.toLowerCase().includes(q) || p.sku.toLowerCase().includes(q) || p.barcode === search.trim()));
  }, [products.data, category, search]);

  const totals = cartTotals(lines);
  const short = overStock(lines);
  const toCart = (p: Product): CartProduct => ({ id: p.id, name: p.name, sellingPrice: p.sellingPrice, taxRateBp: p.taxRateBp, stock: p.stock });

  const reset = () => {
    dispatch({ type: 'clear' });
    setCustomer(null);
    clientRef.current = newClientRef();
  };

  const sale = useMutation({
    mutationFn: (payments: { method: PaymentMethod; amount: number; reference?: string }[]) =>
      api.post<SaleDetail>('/sales', {
        outletId,
        customerId: customer?.id,
        clientRef: clientRef.current,
        items: lines.map((l) => ({ productItemId: l.product.id, quantity: l.quantity, discountAmount: l.discountAmount })),
        payments,
      }),
    onSuccess: (s) => {
      setPayOpen(false);
      setReceipt(s);
      reset();
      toast(`Sale ${s.billNo} completed${s.changeDue ? ` · change ${money(s.changeDue)}` : ''}`, 'success');
      void qc.invalidateQueries({ queryKey: ['products'] });
      void qc.invalidateQueries({ queryKey: ['sales'] });
      void qc.invalidateQueries({ queryKey: ['report'] });
    },
    onError: (e) => {
      // A network failure keeps the same clientRef so retrying cannot double-charge.
      if (e instanceof ApiError && e.code === 'INSUFFICIENT_STOCK') void qc.invalidateQueries({ queryKey: ['products', 'pos', outletId] });
    },
  });

  if (!outletId) return <EmptyState title="No outlet available for selling" />;

  return (
    <div className="pos">
      <section className="pos-products" aria-label="Products">
        {/* Enter (or a barcode scanner, which types + Enter) adds the first matching product */}
        <form
          className="toolbar"
          onSubmit={(e) => {
            e.preventDefault();
            const p = visible.find((x) => (x.stock ?? 0) > (lines.find((l) => l.product.id === x.id)?.quantity ?? 0));
            if (p && search.trim()) {
              dispatch({ type: 'add', product: toCart(p) });
              setSearch('');
            }
          }}
        >
          <SearchInput
            value={search}
            onChange={setSearch}
            placeholder="Search or scan barcode…"
            autoFocus
          />
          {isOwner && (
            <select className="select" style={{ width: 'auto' }} value={ownerOutlet} onChange={(e) => { setOwnerOutlet(e.target.value); reset(); }} aria-label="Selling outlet">
              {me?.outlets.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
            </select>
          )}
        </form>
        <div className="cat-tabs" role="group" aria-label="Categories">
          <button aria-pressed={!category} onClick={() => setCategory('')}>All</button>
          {categories.data?.map((c) => <button key={c.id} aria-pressed={category === c.id} onClick={() => setCategory(c.id)}>{c.name}</button>)}
        </div>
        {products.error ? <ErrorBox error={products.error} retry={() => products.refetch()} /> : !products.data ? <Spinner /> : visible.length === 0 ? <EmptyState title="No products match" /> : (
          <div className="product-grid">
            {visible.map((p) => {
              const inCart = lines.find((l) => l.product.id === p.id)?.quantity ?? 0;
              const left = (p.stock ?? 0) - inCart;
              return (
                <button key={p.id} className="product-tile" disabled={left <= 0} onClick={() => dispatch({ type: 'add', product: toCart(p) })} aria-label={`Add ${p.name} (${p.sku}), ${money(p.sellingPrice)}, ${p.stock} in stock`}>
                  <ProductImage src={p.imageUrl} name={p.name} />
                  <span className="name">{p.name}</span>
                  <span className="subtle sku">{p.sku}</span>
                  <span className="row-between">
                    <span className="price">{money(p.sellingPrice)}</span>
                    <Badge tone={left <= 0 ? 'critical' : left <= 3 ? 'warning' : ''}>{left <= 0 ? 'Sold out' : `${left} left`}</Badge>
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </section>

      <aside className="card cart" aria-label="Current sale">
        <div className="card-head" style={{ paddingBottom: 12 }}>
          <h2>Current sale</h2>
          <span className="subtle">{totals.itemCount} item{totals.itemCount === 1 ? '' : 's'}</span>
        </div>
        <div style={{ padding: '0 16px 12px' }}>
          <CustomerPicker value={customer} onChange={setCustomer} />
        </div>
        <div className="cart-lines">
          {lines.length === 0 && <EmptyState icon="🛒" title="Tap a product to add it" />}
          {lines.map((l) => {
            const gross = l.quantity * l.product.sellingPrice;
            const over = l.product.stock !== null && l.quantity > l.product.stock;
            return (
              <div key={l.product.id} className="cart-line">
                <div>
                  <div style={{ fontWeight: 600 }}>{l.product.name}</div>
                  <div className="subtle">{money(l.product.sellingPrice)} each{l.discountAmount ? ` · −${money(l.discountAmount)}` : ''}</div>
                  {over && <div style={{ color: 'var(--critical)', fontSize: 12 }}>Only {l.product.stock} in stock</div>}
                </div>
                <b className="num right">{money(gross - l.discountAmount)}</b>
                <div className="qty">
                  <button aria-label={`One less ${l.product.name}`} onClick={() => dispatch({ type: 'setQty', productId: l.product.id, quantity: l.quantity - 1 })}>−</button>
                  <input aria-label={`Quantity of ${l.product.name}`} inputMode="numeric" value={l.quantity} onChange={(e) => dispatch({ type: 'setQty', productId: l.product.id, quantity: Number(e.target.value.replace(/\D/g, '')) || 0 })} />
                  <button aria-label={`One more ${l.product.name}`} onClick={() => dispatch({ type: 'setQty', productId: l.product.id, quantity: l.quantity + 1 })}>+</button>
                </div>
                <div className="row" style={{ justifyContent: 'flex-end' }}>
                  <button className="btn btn-ghost btn-sm" onClick={() => setDiscountFor(l.product.id)}>Discount</button>
                  <button className="btn btn-ghost btn-sm" aria-label={`Remove ${l.product.name}`} onClick={() => dispatch({ type: 'remove', productId: l.product.id })}>✕</button>
                </div>
              </div>
            );
          })}
        </div>
        <div className="totals">
          <div className="row-between"><span className="muted">Subtotal</span><span className="num">{money(totals.subtotal)}</span></div>
          {totals.discountTotal > 0 && <div className="row-between"><span className="muted">Discount</span><span className="num">−{money(totals.discountTotal)}</span></div>}
          {totals.taxTotal > 0 && <div className="row-between"><span className="muted">Tax</span><span className="num">{money(totals.taxTotal)}</span></div>}
          <div className="row-between grand"><span>Total</span><span className="num">{money(totals.grandTotal)}</span></div>
        </div>
        <div className="cart-actions">
          {short.length > 0 && <div className="alert alert-warning">Reduce quantities marked in red before charging.</div>}
          <Button variant="primary" size="lg" block disabled={!lines.length || short.length > 0} onClick={() => setPayOpen(true)}>
            Charge {money(totals.grandTotal)}
          </Button>
          <Button block disabled={!lines.length} onClick={async () => { if (await confirm({ title: 'Cancel this sale?', message: 'All items will be removed from the cart. Nothing has been charged.', confirmLabel: 'Cancel sale', danger: true })) reset(); }}>
            Cancel sale
          </Button>
        </div>
      </aside>

      {payOpen && <PaymentModal total={totals.grandTotal} busy={sale.isPending} error={sale.error} onClose={() => { sale.reset(); setPayOpen(false); }} onPay={(p) => sale.mutate(p)} />}
      {receipt && <ReceiptModal sale={receipt} onClose={() => setReceipt(null)} title={`Sale complete · ${receipt.billNo}`} />}
      {discountFor && (
        <DiscountModal
          line={lines.find((l) => l.product.id === discountFor)!}
          onClose={() => setDiscountFor(null)}
          onSave={(amount) => { dispatch({ type: 'setDiscount', productId: discountFor, discountAmount: amount }); setDiscountFor(null); }}
        />
      )}
    </div>
  );
}

/** Product photo with a lettered placeholder when there is no image or it fails to load. */
function ProductImage({ src, name }: { src: string | null; name: string }) {
  const [failed, setFailed] = useState(false);
  if (!src || failed) return <span className="tile-img tile-img-empty" aria-hidden="true">{name.trim().charAt(0).toUpperCase()}</span>;
  return <img className="tile-img" src={src} alt="" loading="lazy" onError={() => setFailed(true)} />;
}

function DiscountModal({ line, onClose, onSave }: { line: { product: CartProduct; quantity: number; discountAmount: number }; onClose: () => void; onSave: (minor: number) => void }) {
  const gross = line.quantity * line.product.sellingPrice;
  const [value, setValue] = useState(line.discountAmount ? fromMinor(line.discountAmount) : '');
  const [mode, setMode] = useState<'amount' | 'percent'>('amount');
  const minor = mode === 'amount' ? toMinor(value || '0') : Math.round((gross * Number(value || 0)) / 100);
  const invalid = Number.isNaN(minor) || minor < 0 || minor > gross;
  return (
    <Modal title={`Discount · ${line.product.name}`} onClose={onClose} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" disabled={invalid} onClick={() => onSave(minor)}>Apply</Button></>}>
      <div className="stack">
        <div className="seg" role="group" aria-label="Discount type">
          <button aria-pressed={mode === 'amount'} onClick={() => setMode('amount')}>Amount</button>
          <button aria-pressed={mode === 'percent'} onClick={() => setMode('percent')}>Percent</button>
        </div>
        <TextField label={mode === 'amount' ? 'Discount amount' : 'Discount %'} inputMode="decimal" value={value} onChange={(e) => setValue(e.target.value)} autoFocus error={invalid ? 'Must be between 0 and the line total' : undefined} hint={`Line total ${money(gross)} · discount ${Number.isNaN(minor) ? '—' : money(minor)}`} />
        <p className="subtle">Cashier discounts above the shop limit need the owner. The server checks this.</p>
      </div>
    </Modal>
  );
}

interface Tender { method: PaymentMethod; amount: string; reference: string }

function PaymentModal({ total, onClose, onPay, busy, error }: { total: number; onClose: () => void; onPay: (p: { method: PaymentMethod; amount: number; reference?: string }[]) => void; busy: boolean; error: unknown }) {
  const [tenders, setTenders] = useState<Tender[]>([{ method: 'CASH', amount: fromMinor(total), reference: '' }]);
  const parsed = tenders.map((t) => ({ ...t, minor: toMinor(t.amount || '0') }));
  const paid = parsed.reduce((s, t) => s + (Number.isNaN(t.minor) ? 0 : t.minor), 0);
  const nonCash = parsed.filter((t) => t.method !== 'CASH').reduce((s, t) => s + (Number.isNaN(t.minor) ? 0 : t.minor), 0);
  const change = paid - total;
  const refErrors = parsed.map((t) => referenceError(t.method, t.reference));
  const invalid = parsed.some((t) => Number.isNaN(t.minor) || t.minor <= 0) || paid < total || nonCash > total || refErrors.some(Boolean);
  const set = (i: number, patch: Partial<Tender>) => setTenders((ts) => ts.map((t, j) => (j === i ? { ...t, ...patch } : t)));

  return (
    <Modal
      title={`Payment · ${money(total)}`}
      onClose={busy ? () => undefined : onClose}
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>Back</Button>
          <Button variant="primary" size="lg" loading={busy} disabled={invalid} onClick={() => onPay(parsed.map((t) => ({ method: t.method, amount: t.minor, reference: t.method === 'CASH' ? undefined : t.reference.trim() })))}>
            Complete sale
          </Button>
        </>
      }
    >
      <div className="stack">
        {error ? <ErrorBox error={error} /> : null}
        {error instanceof ApiError && error.code === 'NETWORK' && <div className="alert alert-info">The sale was not confirmed. Pressing “Complete sale” again is safe – it will not charge twice.</div>}
        {tenders.map((t, i) => (
          <div key={i} className="stack card card-body" style={{ gap: 10 }}>
            <div className="pay-methods" role="group" aria-label="Payment method">
              {PAYMENT_METHODS.map((m) => <button key={m.value} aria-pressed={t.method === m.value} onClick={() => set(i, { method: m.value })}>{m.icon} {m.label}</button>)}
            </div>
            <div className="form-grid">
              <TextField label={t.method === 'CASH' ? 'Cash received' : 'Amount'} inputMode="decimal" value={t.amount} onChange={(e) => set(i, { amount: e.target.value })} />
              {t.method !== 'CASH' && (
                <TextField
                  label="Transaction ID / reference"
                  value={t.reference}
                  onChange={(e) => set(i, { reference: e.target.value })}
                  maxLength={80}
                  placeholder="From the confirmed payment"
                  error={t.reference ? refErrors[i] : undefined}
                  hint={t.reference ? undefined : 'Required. Record the payment only after you have seen it confirmed.'}
                />
              )}
            </div>
            {t.method === 'CASH' && (
              <div className="quick-cash">
                {quickCash(Math.max(0, total - nonCash)).map((v) => <button key={v} className="btn btn-sm" onClick={() => set(i, { amount: fromMinor(v) })}>{money(v)}</button>)}
              </div>
            )}
            {tenders.length > 1 && <button className="btn btn-ghost btn-sm" onClick={() => setTenders((ts) => ts.filter((_, j) => j !== i))}>Remove this payment</button>}
          </div>
        ))}
        {tenders.length < 3 && (
          <button className="btn btn-ghost" onClick={() => setTenders((ts) => [...ts, { method: 'ESEWA', amount: fromMinor(Math.max(0, total - paid)), reference: '' }])}>
            + Split payment
          </button>
        )}
        <div className="row-between" style={{ fontSize: 18 }}>
          <span>{change >= 0 ? 'Change to give' : 'Still to pay'}</span>
          <b className="num" style={{ color: change >= 0 ? 'var(--good)' : 'var(--critical)' }}>{money(Math.abs(change))}</b>
        </div>
        {nonCash > total && <div className="alert alert-warning">Digital (eSewa, Khalti, card, bank, wallet) amounts cannot be more than the total. Only cash can give change.</div>}
      </div>
    </Modal>
  );
}
