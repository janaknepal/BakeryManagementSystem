import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';
import { date, dateTime, int, money, plural, qty, titleCase, todayISO } from '../lib/format';
import { useOutletScope } from '../lib/hooks';
import type { DailyReport, OutletReport } from '../lib/types';
import { Button, Card, ErrorBox, PageHeader, Spinner, StatCard } from '../components/ui';

export function ReportsPage() {
  const scope = useOutletScope();
  const { outletName } = useAuth();
  const [day, setDay] = useState(todayISO());
  const q = useQuery({ queryKey: ['report', 'daily', day, scope], queryFn: () => api.get<DailyReport>('/reports/daily', { date: day, outletId: scope }) });
  const r = q.data;
  return (
    <div className="stack-lg">
      <PageHeader
        title="Daily report"
        subtitle={scope ? outletName(scope) : 'Consolidated – all outlets'}
        actions={
          <>
            <input className="input" type="date" aria-label="Report date" value={day} max={todayISO()} onChange={(e) => setDay(e.target.value || todayISO())} style={{ width: 'auto' }} />
            <Button onClick={() => window.print()} disabled={!r}>🖨 Print</Button>
          </>
        }
      />
      {q.isLoading && <Spinner />}
      {q.error && <ErrorBox error={q.error} retry={() => q.refetch()} />}
      {r && (
        <div className="stack-lg print-area report">
          <div className="print-only"><h2>Daily report · {date(r.date)}</h2><div>{scope ? outletName(scope) : 'All outlets'}</div></div>
          {!r.isFinal && <div className="alert alert-info no-print">The day is still in progress – figures update as sales come in. Generated {dateTime(r.generatedAt)} ({r.timezone}).</div>}
          <div className="stats">
            <StatCard accent label="Net sales" value={money(r.consolidated.netSales)} sub={plural(r.consolidated.billCount, 'bill')} />
            <StatCard label="Collected" value={money(r.consolidated.totalCollected)} sub={`Cash ${money(r.consolidated.cashCollected)}`} />
            <StatCard label="Expenses" value={money(r.consolidated.expenses)} sub={r.consolidated.purchases ? `+ purchases ${money(r.consolidated.purchases)}` : undefined} />
            <StatCard label="Net after expenses" value={money(r.consolidated.netAfterExpenses)} />
            <StatCard label="Wastage (est.)" value={money(r.consolidated.wastageValue)} />
            <StatCard label="Produced" value={int(r.consolidated.productionUnits)} sub={r.consolidated.productionUnits === 1 ? 'unit' : 'units'} />
          </div>

          {r.outlets.length > 1 && (
            <Card title="Outlets side by side" flush>
              <div className="table-wrap">
                <table className="table">
                  <thead><tr><th></th>{r.outlets.map((o) => <th key={o.outlet.id} className="num">{o.outlet.name}</th>)}<th className="num">Total</th></tr></thead>
                  <tbody>
                    {([
                      ['Bills', (o: OutletReport) => o.sales.billCount, int],
                      ['Gross sales', (o: OutletReport) => o.sales.grossSales, money],
                      ['Discounts', (o: OutletReport) => o.sales.discounts, money],
                      ['Tax', (o: OutletReport) => o.sales.tax, money],
                      ['Net sales', (o: OutletReport) => o.sales.netSales, money],
                      ['Voided bills', (o: OutletReport) => o.sales.voidedCount, int],
                      ['Collected', (o: OutletReport) => o.payments.total, money],
                      ['Expenses', (o: OutletReport) => o.expenses.total, money],
                      ['Wastage (est.)', (o: OutletReport) => o.wastage.estimatedValue, money],
                      ['Net after expenses', (o: OutletReport) => o.netAfterExpenses, money],
                      ['Stock at retail', (o: OutletReport) => o.stock.retailValue, money],
                    ] as const).map(([label, get, fmt]) => (
                      <tr key={label}>
                        <td>{label}</td>
                        {r.outlets.map((o) => <td key={o.outlet.id} className="num">{fmt(get(o))}</td>)}
                        <td className="num"><b>{fmt(r.outlets.reduce((t, o) => t + get(o), 0))}</b></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
          )}

          {r.outlets.map((o) => <OutletSection key={o.outlet.id} o={o} />)}

          <div className="grid-2">
            <Card title="Open transfers" flush>
              {r.openTransfers.length ? (
                <table className="table"><tbody>{r.openTransfers.map((t) => <tr key={t.id}><td className="mono">{t.transferNo}</td><td>{outletName(t.fromOutletId)} → {outletName(t.toOutletId)}</td><td>{titleCase(t.status)}</td></tr>)}</tbody></table>
              ) : <div className="card-body muted">None</div>}
            </Card>
            <Card title="Cake orders due" flush>
              {r.ordersDue.length ? (
                <table className="table"><tbody>{r.ordersDue.map((o) => <tr key={o.id}><td>{dateTime(o.dueAt)}</td><td>{o.title}<br /><span className="subtle">{o.customerName}</span></td><td className="num">{money(o.totalAmount - o.paidAmount)} due</td></tr>)}</tbody></table>
              ) : <div className="card-body muted">None</div>}
            </Card>
          </div>
          {r.lowStock.length > 0 && (
            <Card title={`Low stock (${r.lowStock.length})`} flush>
              <table className="table"><tbody>{r.lowStock.map((l) => <tr key={`${l.outletId}${l.itemId}`}><td>{l.outletCode}</td><td>{l.name}</td><td className="num">{qty(l.quantity, l.baseUnit)}</td><td>{l.status === 'OUT' ? 'Out' : 'Low'}</td></tr>)}</tbody></table>
            </Card>
          )}
        </div>
      )}
    </div>
  );
}

function OutletSection({ o }: { o: OutletReport }) {
  return (
    <Card title={o.outlet.name}>
      <div className="grid-3">
        <MiniTable title="Payments by method" rows={Object.entries(o.payments.byMethod).map(([k, v]) => [titleCase(k), money(v)])} />
        <MiniTable title="Best sellers" rows={o.topProducts.slice(0, 8).map((p) => [p.name, `${int(p.quantity)} · ${money(p.revenue)}`])} />
        <MiniTable title="Expenses" rows={o.expenses.byCategory.map((e) => [titleCase(e.category), money(e.amount)])} />
        <MiniTable title="Production" rows={o.production.map((p) => [p.name, `${int(p.quantity)} units`])} />
        <MiniTable title="Ingredients used" rows={o.ingredientsUsed.map((i) => [i.name, qty(i.quantity, i.baseUnit)])} />
        <MiniTable title="Wastage" rows={o.wastage.lines.map((w) => [`${w.name} (${titleCase(w.reason)})`, qty(w.quantity, w.baseUnit)])} />
        <MiniTable
          title="Transfers & orders"
          rows={[
            ['Dispatched', `${o.transfers.dispatched.transfers} · ${int(o.transfers.dispatched.quantity)} units`],
            ['Received', `${o.transfers.received.receipts} · ${int(o.transfers.received.quantity)} units`],
            ['Cake orders taken', `${o.customOrders.count} · ${money(o.customOrders.value)}`],
            ['Purchases', `${o.purchases.purchases} · ${money(o.purchases.totalCost)}`],
          ]}
        />
      </div>
    </Card>
  );
}

function MiniTable({ title, rows }: { title: string; rows: [string, string][] }) {
  return (
    <div>
      <div className="subtle" style={{ fontWeight: 600, marginBottom: 4 }}>{title}</div>
      {rows.length ? (
        <table className="table table-compact"><tbody>{rows.map(([a, b]) => <tr key={a}><td>{a}</td><td className="num">{b}</td></tr>)}</tbody></table>
      ) : <div className="muted">—</div>}
    </div>
  );
}
