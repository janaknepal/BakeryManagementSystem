import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { DataTable } from '../components/DataTable';

type Row = { id: string; name: string; total: number };
const rows: Row[] = Array.from({ length: 30 }, (_, i) => ({ id: String(i), name: `Item ${String(i).padStart(2, '0')}`, total: (i * 37) % 100 }));
const columns = [
  { key: 'name', header: 'Name', render: (r: Row) => r.name, sortValue: (r: Row) => r.name },
  { key: 'total', header: 'Total', numeric: true, render: (r: Row) => String(r.total), sortValue: (r: Row) => r.total },
];

describe('DataTable', () => {
  it('paginates, sorts and reports row clicks', () => {
    const onRowClick = vi.fn();
    render(<DataTable rows={rows} columns={columns} rowKey={(r) => r.id} pageSize={10} onRowClick={onRowClick} />);
    const body = () => screen.getAllByRole('rowgroup')[1];
    expect(within(body()).getAllByRole('row')).toHaveLength(10);
    fireEvent.click(screen.getByRole('button', { name: /total/i }));
    const firstAsc = within(body()).getAllByRole('row')[0];
    expect(firstAsc.textContent).toContain('0');
    fireEvent.click(within(body()).getAllByRole('row')[2]);
    expect(onRowClick).toHaveBeenCalledTimes(1);
  });

  it('shows empty, loading and error states', () => {
    const { rerender } = render(<DataTable rows={[]} columns={columns} rowKey={(r) => r.id} />);
    expect(screen.getByText(/nothing here|no records|no results/i)).toBeInTheDocument();
    rerender(<DataTable rows={undefined} loading columns={columns} rowKey={(r) => r.id} />);
    expect(screen.getByRole('status')).toBeInTheDocument();
    rerender(<DataTable rows={undefined} error={new Error('Boom')} columns={columns} rowKey={(r) => r.id} />);
    expect(screen.getByText('Boom')).toBeInTheDocument();
  });
});
