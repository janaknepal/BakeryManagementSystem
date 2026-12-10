import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router-dom';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';
import { dateTime, int, money, moneyShort, plural, qty, time, titleCase } from '../lib/format';
import type { DailyReport, SaleSummary, SalesTrend, TransferSummary } from '../lib/types';
import { Badge, Card, EmptyState, ErrorBox, PageHeader, Segmented, Spinner, StatCard } from '../components/ui';
import { DataTable } from '../components/DataTable';
import { BarList, ColumnChart, LineChart } from '../components/charts';

/* Outlet colours follow the entity (main = slot 1, branch = slot 2), whatever is filtered. */
const OUTLET_COLOR = { MAIN: 'var(--series-1)', SECONDARY: 'var(--series-2)' } as const;

export function OwnerDashboard() {
  const { me, viewOutletId, setViewOutletId } = useAuth();
  const navigate = useNavigate();
  const outlets = me?.outlets ?? [];
  const scope = viewOutletId || undefined;

  const report = useQuery({ queryKey: ['report', 'daily', 'today', scope], queryFn: () => api.get<DailyReport>('/reports/daily', { outletId: scope }), refetchInterval: 60_000 });
  const trend = useQuery({ queryKey: ['report', 'trend', 7, scope], queryFn: () => api.get<SalesTrend>('/reports/sales-trend', { days: 7, outletId: scope }), refetchInterval: 300_000 });
  const transfers = useQuery({ queryKey: ['transfers', 'open', scope], queryFn: () => api.get<TransferSummary[]>('/transfers', { status: 'REQUESTED,DRAFT,DISPATCHED,PARTIALLY_RECEIVED', outletId: scope, limit: 10 }), refetchInterval: 60_000 });
  const recent = useQuery({ queryKey: ['sales', 'recent', scope], queryFn: () => api.get<SaleSummary[]>('/sales', { outletId: scope, limit: 8 }), refetchInterval: 30_000 });

  const r = report.data;
  const mainR = r?.outlets.find((o) => o.outlet.type === 'MAIN');
  const branchR = r?.outlets.find((o) => o.outlet.type === 'SECONDARY');
  const outletLabel = scope ? outlets.find((o) => o.id === scope)?.name : 'All outlets';

  const trendSeries = (trend.data ? outlets.filter((o) => !scope || o.id === scope) : []).map((o) => ({
    name: o.name,
    color: OUTLET_COLOR[o.type],
    values: trend.data!.days.map((d) => trend.data!.rows.find((x) => x.day === d && x.outletId === o.id)?.netSales ?? 0),
  }));
  const hours = Array.from({ length: 15 }, (_, i) => i + 7); // 07:00 - 21:00
  const hourly = hours.map((h) => r?.outlets.reduce((t, o) => t + (o.hourly.find((x) => x.hour === h)?.netSales ?? 0), 0) ?? 0);
  const paymentTotals: Record<string, number> = {};
  r?.outlets.forEach((o) => Object.entries(o.payments.byMethod).forEach(([m, v]) => (paymentTotals[m] = (paymentTotals[m] ?? 0) + v)));
  const topProducts = new Map<string, { name: string; revenue: number; quantity: number }>();
  r?.outlets.forEach((o) => o.topProducts.forEach((p) => {
    const cur = topProducts.get(p.productItemId) ?? { name: p.name, revenue: 0, quantity: 0 };
    topProducts.set(p.productItemId, { name: p.name, revenue: cur.revenue + p.revenue, quantity: cur.quantity + p.quantity });
  }));

  return (
    <div className="stack-lg">
      <PageHeader
        title="Today at the bakery"
        subtitle={r ? `${new Date(r.date).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' })} · ${outletLabel} · updated ${time(r.generatedAt)}` : outletLabel}
        actions={
          <Segmented
            label="Outlet view"
            value={viewOutletId}
            onChange={setViewOutletId}
            options={[{ value: '', label: 'Both' }, ...outlets.map((o) => ({ value: o.id, label: o.type === 'MAIN' ? 'Main' : 'Branch' }))]}
          />
        }
      />

      {report.error ? <ErrorBox error={report.error} retry={() => report.refetch()} /> : !r ? <Spinner /> : (
        <>
          <div className="stats">
            <StatCard accent label="Total sales today" value={money(r.consolidated.netSales)} sub={`${plural(r.consolidated.billCount, 'bill')}${r.consolidated.voidedCount ? ` · ${r.consolidated.voidedCount} voided` : ''}`} />
            {mainR && <StatCard label={mainR.outlet.name} value={money(mainR.sales.netSales)} sub={`${plural(mainR.sales.billCount, 'bill')} · avg ${money(mainR.sales.averageBill)}`} />}
            {branchR && <StatCard label={branchR.outlet.name} value={money(branchR.sales.netSales)} sub={`${plural(branchR.sales.billCount, 'bill')} · avg ${money(branchR.sales.averageBill)}`} />}
            <StatCard label="Expenses today" value={money(r.consolidated.expenses)} sub={`Purchases ${money(r.consolidated.purchases)}`} />
            <StatCard label="Sales after expenses" value={money(r.consolidated.netAfterExpenses)} sub={`Cash collected ${money(r.consolidated.cashCollected)}`} />
          </div>

          <div className="grid-2">
            <Card title="Sales, last 7 days">
              {trend.data ? (
                <LineChart
                  title="Net sales per day by outlet"
                  labels={trend.data.days.map((d) => new Date(d).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric' }))}
                  series={trendSeries}
                  format={moneyShort}
                />
              ) : <Spinner />}
            </Card>
            <Card title="Sales by hour, today">
              <ColumnChart title="Hour" seriesName="Net sales" labels={hours.map((h) => `${h}:00`)} values={hourly} format={moneyShort} />
            </Card>
          </div>

          <div className="grid-3">
            <Card title="Low-stock alerts" actions={<Link to="/inventory?lowOnly=1" className="subtle">View all</Link>}>
              {r.lowStock.length === 0 ? <EmptyState icon="✅" title="Everything is stocked" /> : (
                <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 8 }}>
                  {r.lowStock.slice(0, 8).map((s) => (
                    <li key={s.outletId + s.itemId} className="row-between">
                      <span>{s.name} <span className="subtle">· {s.outletCode}</span></span>
                      <span className="row"><span className="num subtle">{qty(s.quantity, s.baseUnit)}</span><Badge status={s.status}>{s.status === 'OUT' ? 'Out' : 'Low'}</Badge></span>
                    </li>
                  ))}
                  {r.lowStock.length > 8 && <li className="subtle">+{r.lowStock.length - 8} more</li>}
                </ul>
              )}
            </Card>

            <Card title="Pending stock transfers" actions={<Link to="/transfers" className="subtle">Open transfers</Link>}>
              {transfers.data && transfers.data.length === 0 ? <EmptyState icon="🚚" title="No transfers waiting" /> : (
                <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 8 }}>
                  {transfers.data?.map((t) => (
                    <li key={t.id} className="row-between" style={{ cursor: 'pointer' }} onClick={() => navigate(`/transfers?open=${t.id}`)}>
                      <span><b className="mono">{t.transferNo}</b><br /><span className="subtle">{t.fromOutletName} → {t.toOutletName} · {t.totalSent} units</span></span>
                      <Badge status={t.status} />
                    </li>
                  ))}
                </ul>
              )}
            </Card>

            <Card title="Production today" actions={<Link to="/production" className="subtle">Record batch</Link>}>
              {(mainR?.production.length ?? 0) === 0 ? <EmptyState icon="🥖" title="No batches recorded today" /> : (
                <BarList items={mainR!.production.map((p) => ({ label: p.name, value: p.quantity, sub: `${p.batches} batch${p.batches > 1 ? 'es' : ''}` }))} format={(v) => `${int(v)} pcs`} />
              )}
            </Card>
          </div>

          <div className="grid-3">
            <Card title="Inventory overview">
              <div className="stack">
                {r.outlets.map((o) => (
                  <div key={o.outlet.id} className="row-between">
                    <span className="row"><span className="swatch" style={{ background: OUTLET_COLOR[o.outlet.type] }} />{o.outlet.name}</span>
                    <span className="num" style={{ textAlign: 'right' }}>
                      <b>{money(o.stock.retailValue)}</b>
                      <br /><span className="subtle">{int(o.stock.units)} units · {o.stock.products} products</span>
                    </span>
                  </div>
                ))}
                <p className="subtle">Finished goods on hand at selling price. Wastage today: <b>{money(r.consolidated.wastageValue)}</b></p>
              </div>
            </Card>
            <Card title="Payments received">
              <BarList items={Object.entries(paymentTotals).map(([m, v]) => ({ label: titleCase(m), value: v }))} format={money} />
            </Card>
            <Card title="Best sellers today">
              <BarList items={[...topProducts.values()].sort((a, b) => b.revenue - a.revenue).slice(0, 6).map((p) => ({ label: p.name, value: p.revenue, sub: `${p.quantity} sold` }))} format={money} />
            </Card>
          </div>

          <div className="grid-2">
            <Card title="Recent transactions" flush actions={<Link to="/sales" className="subtle">All sales</Link>}>
              <DataTable
                rows={recent.data}
                loading={recent.isLoading}
                error={recent.error}
                rowKey={(s) => s.id}
                onRowClick={(s) => navigate(`/sales?open=${s.id}`)}
                empty={<EmptyState icon="🧾" title="No sales yet today" />}
                columns={[
                  { key: 'bill', header: 'Bill', render: (s) => <span className="mono">{s.billNo}</span> },
                  { key: 'time', header: 'Time', render: (s) => dateTime(s.createdAt), hideOnMobile: true },
                  { key: 'status', header: 'Status', render: (s) => <Badge status={s.status} /> },
                  { key: 'total', header: 'Total', numeric: true, render: (s) => money(s.grandTotal) },
                ]}
              />
            </Card>
            <Card title="Daily business summary" actions={<Link to="/reports" className="subtle">Full report</Link>}>
              <table className="table">
                <tbody>
                  <tr><td>Gross sales</td><td className="num">{money(r.consolidated.grossSales)}</td></tr>
                  <tr><td>Discounts</td><td className="num">−{money(r.consolidated.discounts)}</td></tr>
                  <tr><td>Tax collected</td><td className="num">{money(r.consolidated.tax)}</td></tr>
                  <tr><td><b>Net sales</b></td><td className="num"><b>{money(r.consolidated.netSales)}</b></td></tr>
                  <tr><td>Expenses</td><td className="num">−{money(r.consolidated.expenses)}</td></tr>
                  <tr><td>Units produced</td><td className="num">{int(r.consolidated.productionUnits)}</td></tr>
                  <tr><td>Cake orders due by tomorrow</td><td className="num">{r.ordersDue.length}</td></tr>
                  <tr><td>Open transfers</td><td className="num">{r.openTransfers.length}</td></tr>
                </tbody>
              </table>
            </Card>
          </div>
        </>
      )}
    </div>
  );
}
