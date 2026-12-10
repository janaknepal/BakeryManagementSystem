import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { dateTime, titleCase } from '../lib/format';
import { Badge, Button, Card, PageHeader } from '../components/ui';
import { DataTable } from '../components/DataTable';
import { useConfirm, useToast } from '../components/overlays';

export interface SessionRow { id: string; userId: string; username: string; fullName: string; role: string; outletId: string | null; ipAddress: string | null; createdAt: string; lastSeenAt: string; expiresAt: string }

/** Signed-in sessions. The owner sees everyone's; a cashier sees their own. */
export function SessionsPage({ embedded }: { embedded?: boolean }) {
  const { me, isOwner, outletName, logout } = useAuth();
  const qc = useQueryClient();
  const toast = useToast();
  const confirm = useConfirm();
  const list = useQuery({ queryKey: ['sessions'], queryFn: () => api.get<SessionRow[]>('/auth/sessions'), refetchInterval: 30_000 });
  const revoke = useMutation({
    mutationFn: (id: string) => api.post(`/auth/sessions/${id}/revoke`),
    onSuccess: (_d, id) => {
      if (id === me?.sessionId) {
        void logout();
        return;
      }
      toast('Session signed out', 'success');
      void qc.invalidateQueries({ queryKey: ['sessions'] });
    },
    onError: (e) => toast(e instanceof ApiError ? e.message : 'Could not sign out session', 'error'),
  });
  const table = (
    <Card flush title="Active sessions">
      <DataTable
        rows={list.data}
        loading={list.isLoading}
        error={list.error}
        onRetry={() => list.refetch()}
        rowKey={(s) => s.id}
        columns={[
          { key: 'u', header: 'User', render: (s) => <><b>{s.fullName}</b>{s.id === me?.sessionId && <> <Badge tone="info">This device</Badge></>}<br /><span className="subtle">{titleCase(s.role)}</span></> },
          { key: 'where', header: 'Outlet', render: (s) => (s.outletId ? outletName(s.outletId) : 'All'), hideOnMobile: true },
          { key: 'ip', header: 'IP', render: (s) => <span className="mono">{s.ipAddress ?? '—'}</span>, hideOnMobile: true },
          { key: 'since', header: 'Since', render: (s) => dateTime(s.createdAt), hideOnMobile: true },
          { key: 'seen', header: 'Last active', render: (s) => dateTime(s.lastSeenAt), sortValue: (s) => s.lastSeenAt },
          {
            key: 'x',
            header: '',
            render: (s) => (
              <Button size="sm" variant="danger" onClick={async () => {
                const self = s.id === me?.sessionId;
                if (await confirm({ title: self ? 'Sign out this device?' : `Sign out ${s.fullName}?`, message: self ? 'You will return to the sign-in screen.' : 'That device is signed out immediately.', danger: true, confirmLabel: 'Sign out' })) revoke.mutate(s.id);
              }}>Sign out</Button>
            ),
          },
        ]}
      />
    </Card>
  );
  if (embedded) return table;
  return (
    <div className="stack-lg">
      <PageHeader title="Active sessions" subtitle={isOwner ? 'Everyone signed in right now. Sign out any device you do not recognise.' : 'Where you are signed in.'} />
      {table}
    </div>
  );
}
