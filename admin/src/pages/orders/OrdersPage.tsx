import { Alert, Badge, Button, Group, Loader, Select, Stack, Table, Tabs, Title, Text, TextInput } from '@mantine/core';
import { useDebouncedValue } from '@mantine/hooks';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useSearchParams } from 'react-router';
import { api, errorMessage } from '../../api/client';
import type { AttentionList, OrderStatus, OrderSummary, Page, UserListItem } from '../../api/types';
import { count, dateTime, points } from '../../lib/format';
import { OrderDrawer } from './OrderDrawer';
import { OrderStatusBadge } from './OrderStatusBadge';
import { useAttention } from '../../lib/attention';
import { ATTENTION_LABEL, SETTLE_LABEL } from './orderStatus';
import { rowLink } from '../../lib/rowLink';
import { IconReceipt, IconSearch } from '@tabler/icons-react';
import { EmptyState } from '../../components/EmptyState';

/**
 * Orders go straight from the retailer to the shop and then to a rider. The admin follows them here
 * and steps in only where one is stuck: the first tab.
 */
const TABS: { value: string; label: string; query: { status?: OrderStatus; scope?: 'open' | 'active' | 'history' } }[] = [
  { value: 'attention', label: 'Needs attention', query: {} },
  { value: 'all', label: 'All', query: {} },
  { value: 'open', label: 'In progress', query: { scope: 'open' } },
  { value: 'placed', label: 'New, with shop', query: { status: 'placed' } },
  { value: 'accepted', label: 'Being packed', query: { status: 'accepted' } },
  { value: 'packed', label: 'Finding a rider', query: { status: 'packed' } },
  { value: 'active', label: 'With riders', query: { scope: 'active' } },
  { value: 'delivered', label: 'Delivered', query: { status: 'delivered' } },
  { value: 'cancelled', label: 'Cancelled', query: { status: 'cancelled' } },
];

function StuckOrders({ rows, loading, onOpen }: { rows: AttentionList['orders']; loading: boolean; onOpen: (id: string) => void }) {
  if (loading) return <Loader />;
  if (rows.length === 0) {
    return (
      <EmptyState icon={IconReceipt} title="Nothing needs you">
        Shops and riders are handling every order. An order shows here when a shop does not answer or no rider takes it.
      </EmptyState>
    );
  }
  return (
    <Table highlightOnHover verticalSpacing="xs">
      <Table.Thead>
        <Table.Tr>
          <Table.Th>Order</Table.Th>
          <Table.Th>Problem</Table.Th>
          <Table.Th>Retailer</Table.Th>
          <Table.Th>Shop</Table.Th>
          <Table.Th>Waiting since</Table.Th>
        </Table.Tr>
      </Table.Thead>
      <Table.Tbody>
        {rows.map((o) => (
          <Table.Tr key={o.id} {...rowLink(() => onOpen(o.id))}>
            <Table.Td ff="monospace" fz="sm">
              {o.orderNumber}
            </Table.Td>
            <Table.Td c="red" fw={600}>
              {ATTENTION_LABEL[o.kind]}
            </Table.Td>
            <Table.Td>{o.retailer}</Table.Td>
            <Table.Td>{o.wholesaler ?? '—'}</Table.Td>
            <Table.Td>{dateTime(o.since)}</Table.Td>
          </Table.Tr>
        ))}
      </Table.Tbody>
    </Table>
  );
}

export function OrdersPage() {
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') ?? 'all';
  const wholesalerId = params.get('wholesalerId') ?? '';
  // Kept in the address, so an alert can open an order even when this page is already showing.
  const openId = params.get('order');
  const setOpenId = (id: string | null) => set('order', id);
  const query = TABS.find((t) => t.value === tab)?.query ?? {};

  const wholesalers = useQuery({
    queryKey: ['wholesalers', 'approved'],
    queryFn: () => api.get<Page<UserListItem>>('/v1/admin/users', { role: 'wholesaler', limit: 100 }),
  });

  const [search, setSearch] = useState('');
  const [q] = useDebouncedValue(search.trim(), 300);
  const attention = useAttention();
  const stuck = attention.data?.orders ?? [];

  const list = useInfiniteQuery({
    queryKey: ['orders', tab, wholesalerId, q],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      api.get<Page<OrderSummary>>('/v1/admin/orders', {
        ...query,
        q: q.length >= 2 ? q : undefined,
        wholesalerId: wholesalerId || undefined,
        cursor: pageParam,
        limit: 50,
      }),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    refetchInterval: 30_000,
    enabled: tab !== 'attention',
  });
  const orders = list.data?.pages.flatMap((p) => p.items) ?? [];

  const set = (key: string, value: string | null) => {
    const next = new URLSearchParams(params);
    if (value && value !== 'all') next.set(key, value);
    else next.delete(key);
    setParams(next, { replace: true });
  };

  return (
    <Stack>
      <Title order={2}>Orders</Title>
      <Tabs value={tab} onChange={(v) => set('tab', v)}>
        <Tabs.List>
          {TABS.map((t) => (
            <Tabs.Tab
              key={t.value}
              value={t.value}
              rightSection={
                t.value === 'attention' && stuck.length > 0 ? (
                  <Badge size="sm" color="red" circle={stuck.length < 10}>
                    {stuck.length}
                  </Badge>
                ) : null
              }
            >
              {t.label}
            </Tabs.Tab>
          ))}
        </Tabs.List>
      </Tabs>
      {tab === 'attention' && <StuckOrders rows={stuck} loading={attention.isLoading} onOpen={setOpenId} />}
      {tab !== 'attention' && (
      <Group>
      <TextInput
        placeholder="Order number, shop or product"
        leftSection={<IconSearch size={16} />}
        value={search}
        onChange={(e) => setSearch(e.currentTarget.value)}
        w={300}
        aria-label="Search orders"
      />
      <Select
        placeholder="All wholesalers"
        clearable
        searchable
        value={wholesalerId || null}
        onChange={(v) => set('wholesalerId', v)}
        data={(wholesalers.data?.items ?? []).map((w) => ({ value: w.id, label: w.businessName ?? w.name }))}
        w={260}
        aria-label="Wholesaler"
      />
      </Group>
      )}

      {list.error && <Alert color="red">{errorMessage(list.error)}</Alert>}
      {tab === 'attention' ? null : list.isLoading ? (
        <Loader />
      ) : orders.length === 0 ? (
        <EmptyState icon={IconReceipt} title="No orders here">
          Orders appear as soon as retailers place them. Try another tab, shop or search.
        </EmptyState>
      ) : (
        <Table highlightOnHover verticalSpacing="xs">
          <Table.Thead>
            <Table.Tr>
              <Table.Th>Order</Table.Th>
              <Table.Th>Retailer</Table.Th>
              <Table.Th>Wholesaler</Table.Th>
              <Table.Th ta="right">Items</Table.Th>
              <Table.Th ta="right">Total</Table.Th>
              <Table.Th>Status</Table.Th>
              <Table.Th>Placed</Table.Th>
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {orders.map((o) => (
              <Table.Tr key={o.id} {...rowLink(() => setOpenId(o.id))}>
                <Table.Td ff="monospace" fz="sm">
                  {o.orderNumber}
                  {o.attention && (
                    <Text size="xs" c="red" fw={600} ff="text">
                      {ATTENTION_LABEL[o.attention]}
                    </Text>
                  )}
                  {o.paymentMethod && o.paymentMethod !== 'normal' && (
                    <Text size="xs" c="violet" fw={600} ff="text">
                      {SETTLE_LABEL[o.paymentMethod]}
                    </Text>
                  )}
                </Table.Td>
                <Table.Td>{o.retailer.shopName}</Table.Td>
                <Table.Td c={o.wholesaler ? undefined : 'dimmed'}>{o.wholesaler?.businessName ?? '—'}</Table.Td>
                <Table.Td ta="right">{count(o.itemCount)}</Table.Td>
                <Table.Td ta="right">{points(o.totalPaise)}</Table.Td>
                <Table.Td>
                  <OrderStatusBadge status={o.status} />
                </Table.Td>
                <Table.Td>{dateTime(o.createdAt)}</Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      )}
      {list.hasNextPage && (
        <Group>
          <Button variant="default" onClick={() => void list.fetchNextPage()} loading={list.isFetchingNextPage}>
            Load more
          </Button>
        </Group>
      )}

      <OrderDrawer orderId={openId} onClose={() => setOpenId(null)} />
    </Stack>
  );
}
