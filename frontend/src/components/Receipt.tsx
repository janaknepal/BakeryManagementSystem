import { money } from '../lib/format';
import { methodLabel } from '../lib/payments';
import type { SaleDetail } from '../lib/types';
import { Button } from './ui';
import { Modal } from './overlays';

export function Receipt({ sale }: { sale: SaleDetail }) {
  const paid = sale.payments.filter((p) => p.amount > 0);
  const refunds = sale.payments.filter((p) => p.amount < 0);
  return (
    <div className="receipt">
      <h3>{sale.outlet.name}</h3>
      {sale.outlet.address && <div className="c">{sale.outlet.address}</div>}
      {sale.outlet.phone && <div className="c">Tel {sale.outlet.phone}</div>}
      <hr />
      <div className="line"><span>Bill</span><span>{sale.billNo}</span></div>
      <div className="line"><span>Date</span><span>{new Date(sale.createdAt).toLocaleString('en-GB')}</span></div>
      <div className="line"><span>Cashier</span><span>{sale.cashier}</span></div>
      {sale.customer && <div className="line"><span>Customer</span><span>{sale.customer.fullName}</span></div>}
      <hr />
      {sale.lines.map((l) => (
        <div key={l.productItemId} style={{ marginBottom: 4 }}>
          <div>{l.name}</div>
          <div className="line"><span>{l.quantity} x {money(l.unitPrice)}</span><span>{money(l.quantity * l.unitPrice)}</span></div>
          {l.discountAmount > 0 && <div className="line"><span>  discount</span><span>-{money(l.discountAmount)}</span></div>}
          {l.taxAmount > 0 && <div className="line"><span>  tax</span><span>{money(l.taxAmount)}</span></div>}
        </div>
      ))}
      <hr />
      <div className="line"><span>Subtotal</span><span>{money(sale.subtotal)}</span></div>
      {sale.discountTotal > 0 && <div className="line"><span>Discount</span><span>-{money(sale.discountTotal)}</span></div>}
      {sale.taxTotal > 0 && <div className="line"><span>Tax</span><span>{money(sale.taxTotal)}</span></div>}
      <div className="line" style={{ fontWeight: 700, fontSize: 14 }}><span>TOTAL</span><span>{money(sale.grandTotal)}</span></div>
      <hr />
      {paid.map((p, i) => <div key={i} className="line"><span>{methodLabel(p.method)}{p.reference ? ` (${p.reference})` : ''}</span><span>{money(p.amount)}</span></div>)}
      {sale.changeDue ? <div className="line"><span>Change</span><span>{money(sale.changeDue)}</span></div> : null}
      {sale.status === 'VOIDED' && (
        <>
          <hr />
          <div className="c" style={{ fontWeight: 700 }}>*** VOIDED ***</div>
          {sale.voidReason && <div className="c">{sale.voidReason}</div>}
          {refunds.map((p, i) => <div key={i} className="line"><span>Refund {methodLabel(p.method)}</span><span>{money(p.amount)}</span></div>)}
        </>
      )}
      <hr />
      <div className="c">Thank you! Please visit again.</div>
    </div>
  );
}

export function ReceiptModal({ sale, onClose, title = 'Receipt' }: { sale: SaleDetail; onClose: () => void; title?: string }) {
  return (
    <Modal
      title={title}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Close</Button>
          <Button variant="primary" onClick={() => window.print()} autoFocus>🖨 Print receipt</Button>
        </>
      }
    >
      <div className="print-area" style={{ background: '#fff', padding: 8, border: '1px dashed var(--border)' }}>
        <Receipt sale={sale} />
      </div>
    </Modal>
  );
}
