import { Alert, Button, Group, Loader, Modal, Stack, Table, Tabs, Text, TextInput, Title } from '@mantine/core';
import { DateTimePicker } from '@mantine/dates';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api, errorMessage } from '../../api/client';
import type { Payout, RiderBalance, RiderCollection, WholesalerBalance } from '../../api/types';
import { PointsInput } from '../../components/MoneyInput';
import { count, dateTime, points } from '../../lib/format';
import { useAction } from '../../lib/mutations';
import { rowLink } from '../../lib/rowLink';
import { IconArrowsExchange } from '@tabler/icons-react';
import { EmptyState } from '../../components/EmptyState';

/**
 * Who still has to hand points to whom. Retailers settle with the shops, so a shop owes Rabzo its
 * commission and the delivery fees; Rabzo owes riders their share. All of it moves outside the app
 * and is recorded here.
 */
export function FinancePage() {
  return (
    <Stack>
      <Title order={2}>Settlements</Title>
      <Tabs defaultValue="wholesalers">
        <Tabs.List>
          <Tabs.Tab value="wholesalers">Rabzo share from shops</Tabs.Tab>
          <Tabs.Tab value="collections">With riders now</Tabs.Tab>
          <Tabs.Tab value="riders">Rider points</Tabs.Tab>
        </Tabs.List>
        <Tabs.Panel value="wholesalers" pt="md">
          <Wholesalers />
        </Tabs.Panel>
        <Tabs.Panel value="collections" pt="md">
          <Collections />
        </Tabs.Panel>
        <Tabs.Panel value="riders" pt="md">
          <Riders />
        </Tabs.Panel>
      </Tabs>
    </Stack>
  );
}

/** Collected at the door for a shop and not yet confirmed by it. */
function Collections() {
  const { data, isLoading, error } = useQuery({
    queryKey: ['finance', 'collections'],
    queryFn: () => api.get<{ items: RiderCollection[] }>('/v1/admin/finance/collections'),
    refetchInterval: 60_000,
  });
  if (isLoading) return <Loader />;
  if (error) return <Alert color="red">{errorMessage(error)}</Alert>;
  const rows = data?.items ?? [];
  if (rows.length === 0) {
    return (
      <EmptyState icon={IconArrowsExchange} title="Nothing to hand over">
        When a rider collects points at the door, they stay here until the shop confirms it has them.
      </EmptyState>
    );
  }
  return (
    <Table>
      <Table.Thead>
        <Table.Tr>
          <Table.Th>Rider</Table.Th>
          <Table.Th>Hand over to</Table.Th>
          <Table.Th ta="right">Orders</Table.Th>
          <Table.Th ta="right">Collected</Table.Th>
          <Table.Th>Since</Table.Th>
        </Table.Tr>
      </Table.Thead>
      <Table.Tbody>
        {rows.map((r) => (
          <Table.Tr key={`${r.partnerId}-${r.shop.id}`}>
            <Table.Td fw={600}>
              {r.name}
              <Text size="xs" c="dimmed">
                {r.phone}
              </Text>
            </Table.Td>
            <Table.Td>{r.shop.name}</Table.Td>
            <Table.Td ta="right">{count(r.orders)}</Table.Td>
            <Table.Td ta="right" fw={700}>
              {points(r.amountPaise)}
            </Table.Td>
            <Table.Td>{dateTime(r.oldestAt)}</Table.Td>
          </Table.Tr>
        ))}
      </Table.Tbody>
    </Table>
  );
}

function Wholesalers() {
  const [selected, setSelected] = useState<{ row: WholesalerBalance; kind: 'receipts' | 'payouts' } | null>(null);
  const { data, isLoading, error } = useQuery({
    queryKey: ['finance', 'wholesalers'],
    queryFn: () => api.get<{ items: WholesalerBalance[] }>('/v1/admin/finance/wholesalers'),
  });
  const rows = data?.items ?? [];
  const totalDue = rows.reduce((s, r) => s + r.commissionDuePaise, 0);

  if (isLoading) return <Loader />;
  if (error) return <Alert color="red">{errorMessage(error)}</Alert>;
  return (
    <Stack>
      <Text size="sm">
        Rabzo share and delivery points due from all shops: <b>{points(totalDue)}</b>
      </Text>
      <Table highlightOnHover>
        <Table.Thead>
          <Table.Tr>
            <Table.Th>Shop</Table.Th>
            <Table.Th ta="right">Delivered orders</Table.Th>
            <Table.Th ta="right">Rabzo share and delivery</Table.Th>
            <Table.Th ta="right">Received</Table.Th>
            <Table.Th ta="right">Due</Table.Th>
          </Table.Tr>
        </Table.Thead>
        <Table.Tbody>
          {rows.map((r) => (
            <Table.Tr key={r.wholesalerId} {...rowLink(() => setSelected({ row: r, kind: 'receipts' }))}>
              <Table.Td fw={600}>
                {r.businessName}
                {r.balancePaise > 0 && (
                  <Button
                    size="compact-xs"
                    variant="light"
                    color="orange"
                    ml="xs"
                    onClick={(e) => {
                      e.stopPropagation();
                      setSelected({ row: r, kind: 'payouts' });
                    }}
                  >
                    Old orders: {points(r.balancePaise)} to give
                  </Button>
                )}
              </Table.Td>
              <Table.Td ta="right">{count(r.deliveredOrders)}</Table.Td>
              <Table.Td ta="right">{points(r.commissionOwedPaise)}</Table.Td>
              <Table.Td ta="right">{points(r.commissionReceivedPaise)}</Table.Td>
              <Table.Td ta="right" fw={r.commissionDuePaise > 0 ? 700 : undefined}>
                {points(r.commissionDuePaise)}
              </Table.Td>
            </Table.Tr>
          ))}
        </Table.Tbody>
      </Table>
      {selected && <SettleModal balance={selected.row} kind={selected.kind} onClose={() => setSelected(null)} />}
    </Stack>
  );
}

/** Records commission received from a shop, or (old orders only) what Rabzo gave the shop. */
function SettleModal({ balance, kind, onClose }: { balance: WholesalerBalance; kind: 'receipts' | 'payouts'; onClose: () => void }) {
  const receiving = kind === 'receipts';
  const due = receiving ? balance.commissionDuePaise : balance.balancePaise;
  const [amount, setAmount] = useState<number | null>(due > 0 ? due : null);
  const [reference, setReference] = useState('');
  const [now] = useState(() => new Date());
  const [paidAt, setPaidAt] = useState<Date | null>(now);
  const history = useQuery({
    queryKey: ['finance', kind, balance.wholesalerId],
    queryFn: () => api.get<{ items: Payout[] }>(`/v1/admin/finance/wholesalers/${balance.wholesalerId}/${kind}`),
  });
  const record = useAction({
    run: () =>
      api.post(`/v1/admin/finance/wholesalers/${balance.wholesalerId}/${kind}`, {
        amountPaise: amount,
        reference: reference.trim(),
        ...(paidAt ? { paidAt: paidAt.toISOString() } : {}),
      }),
    success: receiving ? `Received from ${balance.businessName}` : `Given to ${balance.businessName}`,
    invalidate: [['finance']],
    onDone: onClose,
  });
  const valid = !!amount && amount > 0 && amount <= due && reference.trim().length >= 4;

  return (
    <Modal opened onClose={onClose} title={receiving ? `Rabzo share from ${balance.businessName}` : `Old orders of ${balance.businessName}`} size="lg">
      <Stack>
        <Text size="sm">
          {receiving ? 'Due from the shop' : 'To give to the shop'}: <b>{points(due)}</b>
        </Text>
        {due > 0 ? (
          <>
            <Text size="sm" c="dimmed">
              {receiving ? 'Once you have it, record it here with the transfer reference (UTR).' : 'Transfer it first, then record it here with the transfer reference (UTR).'}
            </Text>
            <Group grow>
              <PointsInput label="Points" required paise={amount} onPaise={setAmount} error={amount && amount > due ? 'More than is due' : undefined} />
              <TextInput label="Transfer reference (UTR)" required value={reference} onChange={(e) => setReference(e.currentTarget.value)} maxLength={60} />
            </Group>
            <DateTimePicker label="Date" value={paidAt} onChange={(v) => setPaidAt(v ? new Date(v) : null)} maxDate={now} />
            <Group justify="flex-end">
              <Button onClick={() => record.mutate(undefined)} disabled={!valid} loading={record.isPending}>
                Record
              </Button>
            </Group>
          </>
        ) : (
          <Text size="sm" c="dimmed">
            Nothing is due right now.
          </Text>
        )}
        <Text fw={600} mt="sm">
          Earlier records
        </Text>
        {history.isLoading ? (
          <Loader size="sm" />
        ) : (history.data?.items ?? []).length === 0 ? (
          <Text size="sm" c="dimmed">
            None yet.
          </Text>
        ) : (
          <Table fz="sm">
            <Table.Tbody>
              {(history.data?.items ?? []).map((p) => (
                <Table.Tr key={p.id}>
                  <Table.Td>{dateTime(p.receivedAt ?? p.paidAt ?? '')}</Table.Td>
                  <Table.Td ff="monospace">{p.reference}</Table.Td>
                  <Table.Td ta="right">{points(p.amountPaise)}</Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        )}
      </Stack>
    </Modal>
  );
}

function Riders() {
  const [settling, setSettling] = useState<RiderBalance | null>(null);
  const [reference, setReference] = useState('');
  const { data, isLoading, error } = useQuery({
    queryKey: ['finance', 'riders'],
    queryFn: () => api.get<{ items: RiderBalance[] }>('/v1/admin/finance/delivery'),
  });
  const settle = useAction({
    run: (r: RiderBalance) => api.post<{ amountPaise: number; deliveries: number }>(`/v1/admin/finance/delivery/${r.partnerId}/settle`, { reference: reference.trim() }),
    success: (res, r) => `Settled ${points(res.amountPaise)} for ${count(res.deliveries)} deliveries to ${r.name}`,
    invalidate: [['finance'], ['dashboard']],
    onDone: () => {
      setSettling(null);
      setReference('');
    },
  });

  if (isLoading) return <Loader />;
  if (error) return <Alert color="red">{errorMessage(error)}</Alert>;
  const rows = data?.items ?? [];
  return (
    <Stack>
      {rows.length === 0 ? (
        <EmptyState icon={IconArrowsExchange} title="Riders have everything">Each delivered order adds the rider's points here.</EmptyState>
      ) : (
        <Table>
          <Table.Thead>
            <Table.Tr>
              <Table.Th>Rider</Table.Th>
              <Table.Th ta="right">Deliveries to settle</Table.Th>
              <Table.Th ta="right">Points to give</Table.Th>
              <Table.Th />
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {rows.map((r) => (
              <Table.Tr key={r.partnerId}>
                <Table.Td fw={600}>{r.name}</Table.Td>
                <Table.Td ta="right">{count(r.unpaidDeliveries)}</Table.Td>
                <Table.Td ta="right">{points(r.unpaidPaise)}</Table.Td>
                <Table.Td ta="right">
                  <Button size="xs" variant="light" onClick={() => setSettling(r)}>
                    Settle
                  </Button>
                </Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      )}
      <Modal opened={!!settling} onClose={() => setSettling(null)} title={settling ? `Settle ${settling.name}` : ''}>
        {settling && (
          <Stack>
            <Text size="sm">
              Marks all {count(settling.unpaidDeliveries)} deliveries ({points(settling.unpaidPaise)}) as settled. Transfer the points to the rider first.
            </Text>
            <TextInput label="Transfer reference" required value={reference} onChange={(e) => setReference(e.currentTarget.value)} maxLength={60} />
            <Group justify="flex-end">
              <Button onClick={() => settle.mutate(settling)} disabled={reference.trim().length < 4} loading={settle.isPending}>
                Mark as settled
              </Button>
            </Group>
          </Stack>
        )}
      </Modal>
    </Stack>
  );
}
