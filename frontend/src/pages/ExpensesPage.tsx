import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { date, money, titleCase, toMinor, todayISO } from '../lib/format';
import { useOutletScope } from '../lib/hooks';
import type { Expense } from '../lib/types';
import { Badge, Button, Card, ErrorBox, PageHeader, SelectField, StatCard, TextField } from '../components/ui';
import { DataTable } from '../components/DataTable';
import { Modal, useConfirm, useToast } from '../components/overlays';
import { BarList } from '../components/charts';

const CATEGORIES = ['RENT', 'UTILITIES', 'SALARY', 'TRANSPORT', 'MAINTENANCE', 'PACKAGING', 'MARKETING', 'OTHER'];
const METHODS = ['CASH', 'CARD', 'WALLET', 'BANK_TRANSFER'];

function monthStart() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`;
}

export function ExpensesPage() {
  const scope = useOutletScope();
  const { isOwner } = useAuth();
  const qc = useQueryClient();
  const toast = useToast();
  const confirm = useConfirm();
  const [from, setFrom] = useState(monthStart());
  const [to, setTo] = useState(todayISO());
  const [showVoided, setShowVoided] = useState(false);
  const [adding, setAdding] = useState(false);
  const list = useQuery({ queryKey: ['expenses', scope, from, to, showVoided], queryFn: () => api.get<Expense[]>('/expenses', { outletId: scope, from, to, includeVoided: showVoided, limit: 200 }) });
  const voidExpense = useMutation({
    mutationFn: ({ id, reason }: { id: string; reason: string }) => api.post(`/expenses/${id}/void`, { reason }),
    onSuccess: () => {
      toast('Expense voided', 'success');
      void qc.invalidateQueries({ queryKey: ['expenses'] });
      void qc.invalidateQueries({ queryKey: ['report'] });
    },
    onError: (e) => toast(e instanceof ApiError ? e.message : 'Could not void', 'error'),
  });
  const live = (list.data ?? []).filter((e) => !e.voidedAt);
  const total = live.reduce((t, e) => t + e.amount, 0);
  const byCat = CATEGORIES.map((c) => ({ label: titleCase(c), value: live.filter((e) => e.category === c).reduce((t, e) => t + e.amount, 0) })).filter((x) => x.value > 0).sort((a, b) => b.value - a.value);
  return (
    <div className="stack-lg">
      <PageHeader title="Expenses" subtitle="Running costs per outlet. Expenses are voided with a reason, never deleted." actions={<Button variant="primary" onClick={() => setAdding(true)}>+ Add expense</Button>} />
      <div className="grid-2">
        <div className="stats" style={{ gridTemplateColumns: '1fr 1fr' }}>
          <StatCard accent label="Total" value={money(total)} sub={`${date(from)} – ${date(to)}`} />
          <StatCard label="Entries" value={live.length} />
        </div>
        <Card title="By category">{byCat.length ? <BarList items={byCat} format={money} /> : <span className="muted">No expenses in this period.</span>}</Card>
      </div>
      <Card
        flush
        title={
          <div className="toolbar">
            <input className="input" type="date" aria-label="From" value={from} max={to} onChange={(e) => setFrom(e.target.value || monthStart())} style={{ width: 'auto' }} />
            <span className="subtle">to</span>
            <input className="input" type="date" aria-label="To" value={to} min={from} max={todayISO()} onChange={(e) => setTo(e.target.value || todayISO())} style={{ width: 'auto' }} />
            <label className="row" style={{ gap: 6 }}><input type="checkbox" checked={showVoided} onChange={(e) => setShowVoided(e.target.checked)} /> Show voided</label>
          </div>
        }
      >
        <DataTable
          rows={list.data}
          loading={list.isLoading}
          error={list.error}
          onRetry={() => list.refetch()}
          rowKey={(e) => e.id}
          columns={[
            { key: 'd', header: 'Date', render: (e) => date(e.expenseDate), sortValue: (e) => e.expenseDate },
            { key: 'o', header: 'Outlet', render: (e) => e.outletCode, hideOnMobile: true },
            { key: 'c', header: 'Category', render: (e) => titleCase(e.category), sortValue: (e) => e.category },
            { key: 'desc', header: 'Description', render: (e) => <>{e.description}{e.voidedAt && <><br /><Badge status="VOIDED" /> <span className="subtle">{e.voidReason}</span></>}</> },
            { key: 'm', header: 'Paid by', render: (e) => titleCase(e.paymentMethod), hideOnMobile: true },
            { key: 'by', header: 'By', render: (e) => e.createdBy, hideOnMobile: true },
            { key: 'a', header: 'Amount', numeric: true, render: (e) => <span style={{ textDecoration: e.voidedAt ? 'line-through' : undefined }}>{money(e.amount)}</span>, sortValue: (e) => e.amount },
            ...(isOwner
              ? [{
                  key: 'x',
                  header: '',
                  render: (e: Expense) => !e.voidedAt && (
                    <Button size="sm" variant="ghost" onClick={async () => {
                      const reason = await confirm({ title: 'Void expense?', message: `${e.description} · ${money(e.amount)}`, requireReason: true, danger: true, confirmLabel: 'Void' });
                      if (reason) voidExpense.mutate({ id: e.id, reason });
                    }}>Void</Button>
                  ),
                }]
              : []),
          ]}
        />
      </Card>
      {adding && <ExpenseForm onClose={() => setAdding(false)} />}
    </div>
  );
}

function ExpenseForm({ onClose }: { onClose: () => void }) {
  const { me, homeOutlet, isOwner } = useAuth();
  const qc = useQueryClient();
  const toast = useToast();
  const [f, setF] = useState({ outletId: homeOutlet?.id ?? '', category: 'OTHER', amount: '', description: '', expenseDate: todayISO(), paymentMethod: 'CASH' });
  const amount = toMinor(f.amount || 'x');
  const invalid = Number.isNaN(amount) || amount <= 0 || !f.description.trim();
  const m = useMutation({
    mutationFn: () => api.post('/expenses', { ...f, amount }),
    onSuccess: () => {
      toast('Expense recorded', 'success');
      void qc.invalidateQueries({ queryKey: ['expenses'] });
      void qc.invalidateQueries({ queryKey: ['report'] });
      onClose();
    },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!invalid) m.mutate();
  };
  return (
    <Modal title="Add expense" onClose={onClose} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" type="submit" form="exp-form" disabled={invalid} loading={m.isPending}>Save</Button></>}>
      <form id="exp-form" className="stack" onSubmit={submit}>
        {m.error && <ErrorBox error={m.error} />}
        <div className="form-grid">
          {isOwner && <SelectField label="Outlet" value={f.outletId} onChange={(e) => setF({ ...f, outletId: e.target.value })} options={(me?.outlets ?? []).map((o) => ({ value: o.id, label: o.name }))} />}
          <SelectField label="Category" value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })} options={CATEGORIES.map((c) => ({ value: c, label: titleCase(c) }))} />
          <TextField label="Amount" inputMode="decimal" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} autoFocus error={f.amount && Number.isNaN(amount) ? 'Enter an amount' : undefined} />
          <TextField label="Date" type="date" value={f.expenseDate} max={todayISO()} onChange={(e) => setF({ ...f, expenseDate: e.target.value })} />
          <SelectField label="Paid by" value={f.paymentMethod} onChange={(e) => setF({ ...f, paymentMethod: e.target.value })} options={METHODS.map((c) => ({ value: c, label: titleCase(c) }))} />
        </div>
        <TextField label="Description" value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} maxLength={255} />
      </form>
    </Modal>
  );
}
