import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { dateTime, money, todayISO } from '../lib/format';
import { useDebounced, useOpenParam, useOutletScope } from '../lib/hooks';
import type { PaymentMethod, SaleDetail, SaleSummary } from '../lib/types';
import { METHOD_OPTIONS, methodLabel } from '../lib/payments';
import { Badge, Button, Card, ErrorBox, PageHeader, SearchInput, Segmented, SelectField, StatCard } from '../components/ui';
import { DataTable } from '../components/DataTable';
import { Modal, useConfirm, useToast } from '../components/overlays';
import { Receipt } from '../components/Receipt';

function dayBounds(day: string) {
  const start = new Date(`${day}T00:00:00`);
  const end = new Date(start.getTime() + 86_400_000);
  return { from: start.toISOString(), to: end.toISOString() };
}

export function SalesPage() {
  const scope = useOutletScope();
  const { isOwner } = useAuth();
  const [day, setDay] = useState(todayISO());
  const [status, setStatus] = useState<'' | 'COMPLETED' | 'VOIDED'>('');
  const [method, setMethod] = useState<'' | PaymentMethod>('');
  const [q, setQ] = useState('');
  const dq = useDebounced(q);
  const [open, setOpen] = useOpenParam();
  const range = dayBounds(day);
  const list = useQuery({ queryKey: ['sales', scope, day, status, method, dq], queryFn: () => api.get<SaleSummary[]>('/sales', { outletId: scope, ...range, status, method, q: dq, limit: 200 }), refetchInterval: 30_000 });

  const completed = list.data?.filter((s) => s.status === 'COMPLETED') ?? [];
  const total = completed.reduce((t, s) => t + s.grandTotal, 0);

  return (
    <div className="stack-lg">
      <PageHeader title={isOwner ? 'Sales history' : "Today's sales"} subtitle="Every bill, with receipts. Bills are never deleted – the owner can void with a reason." />
      <div className="stats">
        <StatCard accent label="Net sales" value={money(total)} sub={day === todayISO() ? 'Today' : day} />
        <StatCard label="Bills" value={completed.length} />
        <StatCard label="Average bill" value={money(completed.length ? Math.round(total / completed.length) : 0)} />
        <StatCard label="Voided" value={(list.data?.length ?? 0) - completed.length} />
      </div>
      <Card
        flush
        title={
          <div className="toolbar">
            <input className="input" type="date" value={day} max={todayISO()} onChange={(e) => setDay(e.target.value || todayISO())} aria-label="Day" style={{ width: 'auto' }} />
            <Segmented label="Status" value={status} onChange={setStatus} options={[{ value: '', label: 'All' }, { value: 'COMPLETED', label: 'Completed' }, { value: 'VOIDED', label: 'Voided' }]} />
            <SelectField aria-label="Payment method" value={method} onChange={(e) => setMethod(e.target.value as '' | PaymentMethod)} options={[{ value: '', label: 'All payment methods' }, ...METHOD_OPTIONS]} />
            <SearchInput value={q} onChange={setQ} placeholder="Invoice / bill number…" />
          </div>
        }
      >
        <DataTable
          rows={list.data}
          loading={list.isLoading}
          error={list.error}
          onRetry={() => list.refetch()}
          rowKey={(s) => s.id}
          onRowClick={(s) => setOpen(s.id)}
          columns={[
            { key: 'bill', header: 'Bill', render: (s) => <span className="mono">{s.billNo}</span>, sortValue: (s) => s.billNo },
            { key: 'time', header: 'Time', render: (s) => dateTime(s.createdAt), sortValue: (s) => s.createdAt },
            { key: 'outlet', header: 'Outlet', render: (s) => s.outletCode, hideOnMobile: true },
            { key: 'cust', header: 'Customer', render: (s) => s.customerName ?? <span className="subtle">Walk-in</span>, hideOnMobile: true },
            { key: 'cashier', header: 'By', render: (s) => s.cashier, hideOnMobile: true },
            { key: 'pay', header: 'Paid by', render: (s) => (s.paymentMethods ? s.paymentMethods.split(',').map(methodLabel).join(' + ') : '—'), hideOnMobile: true },
            { key: 'status', header: 'Status', render: (s) => <Badge status={s.status} /> },
            { key: 'total', header: 'Total', numeric: true, render: (s) => money(s.grandTotal), sortValue: (s) => s.grandTotal },
          ]}
        />
      </Card>
      {open && <SaleModal id={open} onClose={() => setOpen(null)} />}
    </div>
  );
}

function SaleModal({ id, onClose }: { id: string; onClose: () => void }) {
  const { isOwner } = useAuth();
  const qc = useQueryClient();
  const toast = useToast();
  const confirm = useConfirm();
  const q = useQuery({ queryKey: ['sale', id], queryFn: () => api.get<SaleDetail>(`/sales/${id}`) });
  const voidSale = useMutation({
    mutationFn: (reason: string) => api.post<SaleDetail>(`/sales/${id}/void`, { reason }),
    onSuccess: () => {
      toast('Sale voided – stock returned and payment refunded', 'success');
      void qc.invalidateQueries({ queryKey: ['sales'] });
      void qc.invalidateQueries({ queryKey: ['sale', id] });
      void qc.invalidateQueries({ queryKey: ['report'] });
    },
    onError: (e) => toast(e instanceof ApiError ? e.message : 'Could not void', 'error'),
  });
  const s = q.data;
  return (
    <Modal
      title={s ? `Bill ${s.billNo}` : 'Bill'}
      onClose={onClose}
      footer={s && (
        <>
          {isOwner && s.status === 'COMPLETED' && (
            <Button variant="danger" loading={voidSale.isPending} onClick={async () => {
              const reason = await confirm({ title: `Void bill ${s.billNo}?`, message: `Stock goes back to ${s.outlet.name} and ${money(s.grandTotal)} is recorded as refunded. The bill stays on record as VOIDED.`, requireReason: true, danger: true, confirmLabel: 'Void bill' });
              if (reason) voidSale.mutate(reason);
            }}>Void bill</Button>
          )}
          <Button variant="primary" onClick={() => window.print()}>🖨 Print</Button>
        </>
      )}
    >
      {q.error ? <ErrorBox error={q.error} /> : s && (
        <div className="print-area" style={{ border: '1px dashed var(--border)', padding: 8 }}>
          <Receipt sale={s} />
        </div>
      )}
    </Modal>
  );
}

