import {
  Alert,
  Badge,
  Button,
  Drawer,
  Group,
  Loader,
  SegmentedControl,
  Select,
  Stack,
  Table,
  Text,
  Textarea,
  TextInput,
  Title,
} from '@mantine/core';
import { useDebouncedValue } from '@mantine/hooks';
import { notifications } from '@mantine/notifications';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useSearchParams } from 'react-router';
import { api, errorMessage } from '../api/client';
import type { Page, UserListItem, UserStatus, UserWithProfile } from '../api/types';
import { date, dateTime, humanize } from '../lib/format';
import { rowLink } from '../lib/rowLink';
import { IconSearch, IconUsers } from '@tabler/icons-react';
import { EmptyState } from '../components/EmptyState';

const STATUS_COLOR: Record<UserStatus, string> = { pending: 'yellow', approved: 'green', blocked: 'red' };

export function StatusBadge({ status }: { status: UserStatus }) {
  return (
    <Badge color={STATUS_COLOR[status]} variant="light">
      {humanize(status)}
    </Badge>
  );
}

export function UsersPage() {
  const [params, setParams] = useSearchParams();
  const status = (params.get('status') ?? 'pending') as UserStatus | 'all';
  const role = params.get('role') ?? '';
  const [openId, setOpenId] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [q] = useDebouncedValue(search.trim(), 300);

  const list = useInfiniteQuery({
    queryKey: ['users', status, role, q],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      api.get<Page<UserListItem>>('/v1/admin/users', {
        status: status === 'all' ? undefined : status,
        role: role || undefined,
        q: q.length >= 2 ? q : undefined,
        cursor: pageParam,
        limit: 50,
      }),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  const users = list.data?.pages.flatMap((p) => p.items) ?? [];

  const set = (key: string, value: string) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    setParams(next, { replace: true });
  };

  return (
    <Stack>
      <Title order={2}>Users</Title>
      <Group>
        <SegmentedControl
          value={status}
          onChange={(v) => set('status', v)}
          data={[
            { value: 'pending', label: 'Pending' },
            { value: 'approved', label: 'Approved' },
            { value: 'blocked', label: 'Blocked' },
            { value: 'all', label: 'All' },
          ]}
        />
        <Select
          placeholder="All roles"
          clearable
          value={role || null}
          onChange={(v) => set('role', v ?? '')}
          data={[
            { value: 'retailer', label: 'Retailers' },
            { value: 'wholesaler', label: 'Wholesalers' },
            { value: 'delivery', label: 'Delivery partners' },
          ]}
          w={190}
          aria-label="Role"
        />
        <TextInput
          placeholder="Search name, shop, phone or email"
          leftSection={<IconSearch size={16} />}
          value={search}
          onChange={(e) => setSearch(e.currentTarget.value)}
          w={300}
          aria-label="Search users"
        />
      </Group>

      {list.error && <Alert color="red">{errorMessage(list.error)}</Alert>}
      {list.isLoading ? (
        <Loader />
      ) : users.length === 0 ? (
        <EmptyState icon={IconUsers} title={q ? 'No one matches your search' : 'No accounts here'}>
          {q ? 'Try a different name, shop, phone number or email.' : 'New accounts and new sign-ins appear under Pending as soon as they are requested in the apps.'}
        </EmptyState>
      ) : (
        <Table highlightOnHover verticalSpacing="xs">
          <Table.Thead>
            <Table.Tr>
              <Table.Th>Business / name</Table.Th>
              <Table.Th>Role</Table.Th>
              <Table.Th>Contact</Table.Th>
              <Table.Th>Status</Table.Th>
              <Table.Th>Joined</Table.Th>
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {users.map((u) => (
              <Table.Tr key={u.id} {...rowLink(() => setOpenId(u.id))}>
                <Table.Td>
                  <Text size="sm" fw={600}>
                    {u.businessName ?? u.name}
                  </Text>
                  {u.businessName && (
                    <Text size="xs" c="dimmed">
                      {u.name}
                    </Text>
                  )}
                </Table.Td>
                <Table.Td>{humanize(u.role)}</Table.Td>
                <Table.Td>{u.phone ?? u.email}</Table.Td>
                <Table.Td>
                  <Group gap={6}>
                    <StatusBadge status={u.status} />
                    {u.loginPending && (
                      <Badge color="orange" variant="filled">
                        New sign-in
                      </Badge>
                    )}
                  </Group>
                </Table.Td>
                <Table.Td>{date(u.createdAt)}</Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      )}
      {list.hasNextPage && (
        <Button variant="default" onClick={() => void list.fetchNextPage()} loading={list.isFetchingNextPage} w="fit-content">
          Load more
        </Button>
      )}

      <UserDrawer key={openId ?? 'closed'} userId={openId} onClose={() => setOpenId(null)} />
    </Stack>
  );
}

function UserDrawer({ userId, onClose }: { userId: string | null; onClose: () => void }) {
  const qc = useQueryClient();
  const [reason, setReason] = useState('');
  const detail = useQuery({
    queryKey: ['user', userId],
    queryFn: () => api.get<UserWithProfile>(`/v1/admin/users/${userId}`),
    enabled: !!userId,
  });

  const action = useMutation({
    mutationFn: ({ kind }: { kind: 'approve' | 'block' }) =>
      api.post<UserWithProfile>(`/v1/admin/users/${userId}/${kind}`, kind === 'block' ? { reason } : {}),
    onSuccess: (u, { kind }) => {
      notifications.show({ color: kind === 'block' ? 'red' : 'green', message: `${u.name} ${kind === 'block' ? 'blocked' : 'approved'}` });
      setReason('');
      void qc.invalidateQueries({ queryKey: ['users'] });
      void qc.invalidateQueries({ queryKey: ['dashboard'] });
      qc.setQueryData(['user', userId], u);
    },
    onError: (err) => notifications.show({ color: 'red', message: errorMessage(err) }),
  });

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['users'] });
    void qc.invalidateQueries({ queryKey: ['dashboard'] });
  };
  const decide = useMutation({
    mutationFn: ({ id, kind }: { id: string; kind: 'approve' | 'reject' }) =>
      api.post<UserWithProfile>(`/v1/admin/users/${userId}/logins/${id}/${kind}`, {}),
    onSuccess: (next, { kind }) => {
      notifications.show({ color: 'green', message: kind === 'approve' ? 'Sign-in approved. Other devices are signed out.' : 'Sign-in rejected' });
      qc.setQueryData(['user', userId], next);
      refresh();
    },
    onError: (err) => {
      notifications.show({ color: 'red', message: errorMessage(err) });
      void detail.refetch();
    },
  });

  // Shown once, and only held here until the drawer closes.
  const [tempPassword, setTempPassword] = useState<string | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  const reset = useMutation({
    mutationFn: () => api.post<{ password: string }>(`/v1/admin/users/${userId}/reset-password`, {}),
    onSuccess: (r) => {
      setTempPassword(r.password);
      setConfirmReset(false);
      void detail.refetch();
      refresh();
    },
    onError: (err) => notifications.show({ color: 'red', message: errorMessage(err) }),
  });

  const u = detail.data;
  return (
    <Drawer opened={!!userId} onClose={onClose} position="right" size="md" title={u?.name ?? 'User'}>
      {detail.isLoading || !u ? (
        <Loader />
      ) : (
        <Stack>
          <Group>
            <StatusBadge status={u.status} />
            <Badge variant="outline" color="gray">
              {humanize(u.role)}
            </Badge>
          </Group>
          <Table fz="sm" verticalSpacing={4}>
            <Table.Tbody>
              <Row label="User ID" value={u.username ?? null} />
              <Row label="Phone (not checked by SMS)" value={u.phone} />
              <Row label="Signed in since" value={u.activeSince ? dateTime(u.activeSince) : 'Not signed in'} />
              <Row label="Email" value={u.email ? `${u.email}${u.emailVerified ? '' : ' (not verified)'}` : null} />
              <Row label="Joined" value={dateTime(u.createdAt)} />
              {u.statusReason && <Row label="Status reason" value={u.statusReason} />}
              {Object.entries(u.profile ?? {}).map(([k, v]) => (
                <Row key={k} label={humanize(k.replace(/([A-Z])/g, '_$1').toLowerCase())} value={v === null ? null : String(v)} />
              ))}
            </Table.Tbody>
          </Table>

          {u.status === 'approved' && (u.loginRequests ?? []).length > 0 && (
            <Alert color="orange" title="Sign-in waiting for approval">
              <Text size="sm" mb="sm">
                Call the user on their saved number before approving. Approving signs out their other device.
              </Text>
              {(u.loginRequests ?? []).map((r) => (
                <Stack key={r.id} gap={6} mb="sm">
                  <Text size="sm">
                    {dateTime(r.createdAt)} · {r.ip ?? 'Unknown address'} · {r.userAgent ?? 'Unknown device'}
                  </Text>
                  <Group gap="xs">
                    <Button size="xs" color="green" loading={decide.isPending} onClick={() => decide.mutate({ id: r.id, kind: 'approve' })}>
                      Approve sign-in
                    </Button>
                    <Button size="xs" color="red" variant="light" loading={decide.isPending} onClick={() => decide.mutate({ id: r.id, kind: 'reject' })}>
                      Reject
                    </Button>
                  </Group>
                </Stack>
              ))}
            </Alert>
          )}

          {tempPassword ? (
            <Alert color="blue" title="Temporary password (shown only once)">
              <Text ff="monospace" fw={700} fz="lg">
                {tempPassword}
              </Text>
              <Text size="sm">Tell only the user. Their next sign-in also needs your approval.</Text>
            </Alert>
          ) : confirmReset ? (
            <Alert color="orange" title="Reset this password?">
              <Text size="sm" mb="sm">
                The user is signed out everywhere. Call them on their saved number first to check the request is genuine.
              </Text>
              <Group gap="xs">
                <Button size="xs" color="orange" loading={reset.isPending} onClick={() => reset.mutate()}>
                  Reset password
                </Button>
                <Button size="xs" variant="default" onClick={() => setConfirmReset(false)}>
                  Cancel
                </Button>
              </Group>
            </Alert>
          ) : (
            <Button variant="default" onClick={() => setConfirmReset(true)}>
              Reset password
            </Button>
          )}

          {u.status !== 'approved' && (
            <Button color="green" onClick={() => action.mutate({ kind: 'approve' })} loading={action.isPending}>
              {u.status === 'blocked' ? 'Unblock' : 'Approve'}
            </Button>
          )}
          {u.status !== 'blocked' && (
            <Stack gap="xs">
              <Textarea
                label="Reason for blocking"
                description="Shown to the user. Blocking signs them out everywhere at once."
                value={reason}
                onChange={(e) => setReason(e.currentTarget.value)}
                maxLength={500}
              />
              <Button color="red" variant="light" disabled={!reason.trim()} onClick={() => action.mutate({ kind: 'block' })} loading={action.isPending}>
                Block
              </Button>
            </Stack>
          )}
        </Stack>
      )}
    </Drawer>
  );
}

function Row({ label, value }: { label: string; value: string | null }) {
  return (
    <Table.Tr>
      <Table.Td c="dimmed" w={140}>
        {label}
      </Table.Td>
      <Table.Td>{value ?? '—'}</Table.Td>
    </Table.Tr>
  );
}
