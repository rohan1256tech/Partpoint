import {
  Alert,
  Badge,
  Button,
  Group,
  Loader,
  Modal,
  NumberInput,
  Paper,
  Progress,
  SegmentedControl,
  Select,
  SimpleGrid,
  Stack,
  Switch,
  Table,
  Text,
  TextInput,
  Title,
} from '@mantine/core';
import { useDebouncedValue } from '@mantine/hooks';
import { IconPlus } from '@tabler/icons-react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api, errorMessage } from '../../api/client';
import type { CreditAccount, CreditPayment, Page, PayLaterBill, PayLaterTotals, UserListItem, PlatformSettings } from '../../api/types';
import { PayLaterBadge } from '../orders/PayLaterInfo';
import { date, dateTime, humanize, istToday, points } from '../../lib/format';
import { useAction } from '../../lib/mutations';

const REFRESH = [['pay-later'], ['orders'], ['order']];
const methodLabel = (m: string) => (m === 'upi' ? 'Online' : m === 'cash' ? 'In hand' : humanize(m));
const toPaise = (v: string | number) => Math.round(Number(v) * 100);

function Total({ label, paise, color }: { label: string; paise: number; color?: string }) {
  return (
    <Paper p="lg" withBorder>
      <Text size="sm" c="dimmed">
        {label}
      </Text>
      <Text fz={26} fw={800} c={paise > 0 ? color : undefined}>
        {points(paise)}
      </Text>
    </Paper>
  );
}

/**
 * Which retailers and shops are paired. A paired retailer can settle on delivery through the rider and,
 * when a limit is set, settle later. The points are owed to the shop, not to Rabzo.
 */
export function PayLaterPage() {
  const [tab, setTab] = useState<'bills' | 'accounts'>('accounts');
  const [editing, setEditing] = useState<CreditAccount | 'new' | null>(null);
  const accounts = useQuery({
    queryKey: ['pay-later', 'accounts'],
    queryFn: () => api.get<{ items: CreditAccount[]; totals: PayLaterTotals }>('/v1/admin/pay-later/accounts'),
  });

  if (accounts.isLoading) return <Loader />;
  if (accounts.error || !accounts.data) return <Alert color="red">{errorMessage(accounts.error)}</Alert>;
  const { items, totals } = accounts.data;

  return (
    <Stack>
      <Group justify="space-between">
        <Title order={2}>Shop pairs</Title>
        <Button leftSection={<IconPlus size={16} />} onClick={() => setEditing('new')}>
          New pair
        </Button>
      </Group>
      <SimpleGrid cols={{ base: 1, sm: 3 }}>
        <Total label="Settle Later, all orders" paise={totals.owedPaise} />
        <Total label="Delivered, not yet due" paise={totals.duePaise} />
        <Total label="Overdue" paise={totals.overduePaise} color="red" />
      </SimpleGrid>
      <SegmentedControl
        w="fit-content"
        value={tab}
        onChange={(v) => setTab(v as typeof tab)}
        data={[
          { value: 'accounts', label: `Pairs (${items.length})` },
          { value: 'bills', label: 'Settle Later orders' },
        ]}
      />
      {tab === 'bills' ? <Bills accounts={items} /> : <Accounts items={items} onEdit={setEditing} />}
      {editing && <AccountModal account={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
    </Stack>
  );
}

function Accounts({ items, onEdit }: { items: CreditAccount[]; onEdit: (a: CreditAccount) => void }) {
  if (items.length === 0) {
    return <Alert color="blue">No pairs yet. Pair a retailer with a shop to let them settle on delivery, or later up to a limit. Others can still order and settle directly with the shop.</Alert>;
  }
  return (
    <Table.ScrollContainer minWidth={800}>
      <Table verticalSpacing="xs">
        <Table.Thead>
          <Table.Tr>
            <Table.Th>Retailer</Table.Th>
            <Table.Th>Wholesaler</Table.Th>
            <Table.Th>On delivery</Table.Th>
            <Table.Th>Settle Later used</Table.Th>
            <Table.Th ta="right">Overdue</Table.Th>
            <Table.Th>Days</Table.Th>
            <Table.Th>Status</Table.Th>
            <Table.Th />
          </Table.Tr>
        </Table.Thead>
        <Table.Tbody>
          {items.map((a) => (
            <Table.Tr key={a.id}>
              <Table.Td fw={600}>{a.retailer.shopName}</Table.Td>
              <Table.Td>{a.wholesaler.businessName}</Table.Td>
              <Table.Td>
                <Badge variant="light" color={a.onDelivery ? 'green' : 'gray'}>
                  {a.onDelivery ? 'Yes' : 'No'}
                </Badge>
              </Table.Td>
              <Table.Td miw={180}>
                {a.creditLimitPaise === 0 && a.usedPaise === 0 ? (
                  <Text size="sm" c="dimmed">
                    Off
                  </Text>
                ) : (
                  <>
                <Text size="sm">
                  {points(a.usedPaise)} of {points(a.creditLimitPaise)}
                </Text>
                <Progress
                  size="sm"
                  mt={4}
                  value={a.creditLimitPaise ? Math.min(100, (a.usedPaise / a.creditLimitPaise) * 100) : 100}
                  color={a.usedPaise >= a.creditLimitPaise ? 'red' : 'teal'}
                />
                  </>
                )}
              </Table.Td>
              <Table.Td ta="right" c={a.overduePaise > 0 ? 'red' : 'dimmed'}>
                {points(a.overduePaise)}
              </Table.Td>
              <Table.Td>{a.dueDays}</Table.Td>
              <Table.Td>
                <Badge variant="light" color={a.isActive ? 'green' : 'gray'}>
                  {a.isActive ? 'Active' : 'Off'}
                </Badge>
              </Table.Td>
              <Table.Td>
                <Button size="xs" variant="default" onClick={() => onEdit(a)}>
                  Edit
                </Button>
              </Table.Td>
            </Table.Tr>
          ))}
        </Table.Tbody>
      </Table>
    </Table.ScrollContainer>
  );
}

function UserPicker({ role, value, onChange }: { role: 'retailer' | 'wholesaler'; value: string | null; onChange: (v: string | null) => void }) {
  const [search, setSearch] = useState('');
  const [q] = useDebouncedValue(search.trim(), 300);
  // Once someone is picked, the box shows their label; that is not a search.
  const term = !value && q.length >= 2 ? q : undefined;
  const users = useQuery({
    queryKey: ['users', 'picker', role, term],
    queryFn: () => api.get<Page<UserListItem>>('/v1/admin/users', { status: 'approved', role, q: term, limit: 50 }),
    placeholderData: keepPreviousData,
  });
  return (
    <Select
      label={humanize(role)}
      placeholder="Search by name, shop or phone"
      searchable
      clearable
      value={value}
      onChange={onChange}
      onSearchChange={setSearch}
      filter={({ options }) => options}
      nothingFoundMessage={users.isFetching ? 'Searching…' : `No approved ${role} found`}
      data={(users.data?.items ?? []).map((u) => ({ value: u.id, label: [u.businessName ?? u.name, u.phone].filter(Boolean).join(' · ') }))}
    />
  );
}

function AccountModal({ account, onClose }: { account: CreditAccount | null; onClose: () => void }) {
  const [retailerId, setRetailerId] = useState<string | null>(null);
  const [wholesalerId, setWholesalerId] = useState<string | null>(null);
  const [limit, setLimit] = useState<string | number>(account ? account.creditLimitPaise / 100 : 0);
  const [typedDays, setDays] = useState<string | number | null>(account?.dueDays ?? null);
  const settings = useQuery({ queryKey: ['settings'], queryFn: () => api.get<PlatformSettings>('/v1/admin/settings'), enabled: !account });
  const days = typedDays ?? settings.data?.settleLaterDays ?? 15;
  const [onDelivery, setOnDelivery] = useState(account?.onDelivery ?? true);
  const [active, setActive] = useState(account?.isActive ?? true);

  const save = useAction({
    run: () => {
      const terms = { creditLimitPaise: toPaise(limit), dueDays: Number(days), onDelivery };
      return account
        ? api.patch(`/v1/admin/pay-later/accounts/${account.id}`, { ...terms, isActive: active })
        : api.post('/v1/admin/pay-later/accounts', { retailerId, wholesalerId, ...terms });
    },
    success: account ? 'Pair updated' : 'Pair created',
    invalidate: REFRESH,
    onDone: onClose,
  });
  const ready = limit !== '' && Number(limit) >= 0 && Number(days) >= 1 && (account || (retailerId && wholesalerId));

  return (
    <Modal opened onClose={onClose} title={account ? `${account.retailer.shopName} and ${account.wholesaler.businessName}` : 'New pair'}>
      <Stack>
        {!account && (
          <>
            <UserPicker role="retailer" value={retailerId} onChange={setRetailerId} />
            <UserPicker role="wholesaler" value={wholesalerId} onChange={setWholesalerId} />
          </>
        )}
        <Switch
          label="Settle on delivery"
          description="The rider collects the points at the door and hands them to the shop."
          checked={onDelivery}
          onChange={(e) => setOnDelivery(e.currentTarget.checked)}
        />
        <NumberInput label="Settle Later limit" description="The most this retailer can owe the shop at one time. 0 = no settling later." suffix=" points" min={0} max={10_000_000} decimalScale={2} thousandSeparator="," thousandsGroupStyle="lakh" value={limit} onChange={setLimit} />
        <NumberInput
          label="Days to settle after delivery"
          description="For new orders. Existing orders keep their dates."
          min={1}
          max={365}
          allowDecimal={false}
          value={days}
          onChange={setDays}
        />
        {account && (
          <Switch
            label="Can be used for new orders"
            description="Turning this off does not change existing orders."
            checked={active}
            onChange={(e) => setActive(e.currentTarget.checked)}
          />
        )}
        <Button disabled={!ready} loading={save.isPending} onClick={() => save.mutate(undefined)}>
          Save
        </Button>
      </Stack>
    </Modal>
  );
}

function Bills({ accounts }: { accounts: CreditAccount[] }) {
  const [state, setState] = useState('open');
  const [accountId, setAccountId] = useState<string | null>(null);
  const [open, setOpen] = useState<PayLaterBill | null>(null);
  const bills = useQuery({
    queryKey: ['pay-later', 'bills', state, accountId],
    queryFn: () => api.get<{ items: PayLaterBill[]; hasMore: boolean }>('/v1/admin/pay-later/bills', { state, accountId: accountId ?? undefined }),
  });

  return (
    <Stack>
      <Group>
        <SegmentedControl
          value={state}
          onChange={setState}
          data={[
            { value: 'open', label: 'Open' },
            { value: 'overdue', label: 'Overdue' },
            { value: 'paid', label: 'Settled' },
            { value: 'all', label: 'All' },
          ]}
        />
        <Select
          placeholder="All pairs"
          aria-label="Pair"
          searchable
          clearable
          w={320}
          value={accountId}
          onChange={setAccountId}
          data={accounts.map((a) => ({ value: a.id, label: `${a.retailer.shopName} · ${a.wholesaler.businessName}` }))}
        />
      </Group>
      {bills.error && <Alert color="red">{errorMessage(bills.error)}</Alert>}
      {bills.isLoading && <Loader />}
      {bills.data?.items.length === 0 && <Alert color="blue">No orders here.</Alert>}
      {bills.data?.hasMore && <Alert color="orange">Only the first 500 orders are shown. Choose a pair to see the rest. The totals above include every bill.</Alert>}
      {!!bills.data?.items.length && (
        <Table.ScrollContainer minWidth={900}>
          <Table verticalSpacing="xs">
            <Table.Thead>
              <Table.Tr>
                <Table.Th>Order</Table.Th>
                <Table.Th>Retailer</Table.Th>
                <Table.Th>Wholesaler</Table.Th>
                <Table.Th ta="right">Total</Table.Th>
                <Table.Th ta="right">Left</Table.Th>
                <Table.Th>Due</Table.Th>
                <Table.Th>Status</Table.Th>
                <Table.Th />
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {bills.data.items.map((b) => (
                <Table.Tr key={b.orderId}>
                  <Table.Td ff="monospace" fz="sm">
                    {b.orderNumber}
                  </Table.Td>
                  <Table.Td>{b.retailer.shopName}</Table.Td>
                  <Table.Td>{b.wholesaler?.businessName ?? '—'}</Table.Td>
                  <Table.Td ta="right">{points(b.totalPaise)}</Table.Td>
                  <Table.Td ta="right" fw={600}>
                    {points(b.remainingPaise)}
                  </Table.Td>
                  <Table.Td>{b.dueAt ? date(b.dueAt) : `${b.dueDays} days after delivery`}</Table.Td>
                  <Table.Td>
                    <PayLaterBadge state={b.state} />
                  </Table.Td>
                  <Table.Td>
                    <Button size="xs" variant="default" onClick={() => setOpen(b)}>
                      Receipts
                    </Button>
                  </Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        </Table.ScrollContainer>
      )}
      {open && <PaymentsModal bill={open} onChange={setOpen} onClose={() => setOpen(null)} />}
    </Stack>
  );
}

function PaymentsModal({ bill, onChange, onClose }: { bill: PayLaterBill; onChange: (b: PayLaterBill) => void; onClose: () => void }) {
  const [amount, setAmount] = useState<string | number>(bill.remainingPaise / 100);
  const [method, setMethod] = useState('upi');
  const [reference, setReference] = useState('');
  const [day, setDay] = useState(istToday());
  // The same key is sent again if saving is retried, so one payment is never recorded twice.
  const [key, setKey] = useState(() => crypto.randomUUID());
  const [voiding, setVoiding] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const payments = useQuery({
    queryKey: ['pay-later', 'payments', bill.orderId],
    queryFn: () => api.get<{ items: CreditPayment[] }>(`/v1/admin/pay-later/bills/${bill.orderId}/payments`),
  });

  const done = (next: PayLaterBill) => {
    onChange(next);
    setAmount(next.remainingPaise / 100);
    setReference('');
    setKey(crypto.randomUUID());
    setVoiding(null);
    setReason('');
  };
  const record = useAction({
    run: () =>
      api.post<PayLaterBill>(`/v1/admin/pay-later/bills/${bill.orderId}/payments`, {
        amountPaise: toPaise(amount),
        method,
        reference: reference.trim() || undefined,
        // Today means now; an earlier day is recorded at noon India time.
        paidAt: day === istToday() ? undefined : `${day}T12:00:00+05:30`,
        idempotencyKey: key,
      }),
    success: 'Receipt recorded',
    invalidate: REFRESH,
    onDone: done,
  });
  const voidPayment = useAction({
    run: (id: string) => api.post<PayLaterBill>(`/v1/admin/pay-later/payments/${id}/void`, { reason }),
    success: 'Receipt cancelled',
    invalidate: REFRESH,
    onDone: done,
  });
  const paise = toPaise(amount);
  const delivered = bill.orderStatus === 'delivered';

  return (
    <Modal opened onClose={onClose} size="lg" title={`${bill.orderNumber} · ${bill.retailer.shopName}`}>
      <Stack>
        <Group>
          <PayLaterBadge state={bill.state} />
          <Text size="sm">
            {points(bill.paidPaise)} settled of {points(bill.totalPaise)}. <b>{points(bill.remainingPaise)} left.</b>
          </Text>
        </Group>

        {payments.error && <Alert color="red">{errorMessage(payments.error)}</Alert>}
        {payments.data?.items.map((p) => (
          <Paper key={p.id} withBorder p="sm">
            <Group justify="space-between">
              <div>
                <Text fw={600} td={p.voidedAt ? 'line-through' : undefined}>
                  {points(p.amountPaise)} · {methodLabel(p.method)}
                </Text>
                <Text size="xs" c="dimmed">
                  {dateTime(p.paidAt)}
                  {p.reference ? ` · Ref ${p.reference}` : ''}
                </Text>
                {p.voidedAt && (
                  <Text size="xs" c="red">
                    Cancelled: {p.voidReason}
                  </Text>
                )}
              </div>
              {!p.voidedAt && voiding !== p.id && (
                <Button size="xs" variant="subtle" color="red" onClick={() => setVoiding(p.id)}>
                  Cancel receipt
                </Button>
              )}
            </Group>
            {voiding === p.id && (
              <Group mt="sm" align="flex-end">
                <TextInput flex={1} label="Why is this receipt wrong?" maxLength={500} value={reason} onChange={(e) => setReason(e.currentTarget.value)} />
                <Button color="red" disabled={!reason.trim()} loading={voidPayment.isPending} onClick={() => voidPayment.mutate(p.id)}>
                  Cancel receipt
                </Button>
                <Button variant="default" onClick={() => setVoiding(null)}>
                  Keep
                </Button>
              </Group>
            )}
          </Paper>
        ))}

        {!delivered && bill.state !== 'cancelled' && <Alert color="blue">You can record receipts once the order is delivered.</Alert>}
        {delivered && bill.remainingPaise > 0 && (
          <>
            <Group grow>
              <NumberInput
                label="Received by the shop"
                suffix=" points"
                min={0}
                decimalScale={2}
                thousandSeparator=","
                thousandsGroupStyle="lakh"
                value={amount}
                onChange={setAmount}
                error={paise > bill.remainingPaise ? 'More than is left' : undefined}
              />
              <Select
                label="Received by"
                allowDeselect={false}
                value={method}
                onChange={(v) => setMethod(v ?? 'upi')}
                data={['upi', 'cash', 'other'].map((m) => ({ value: m, label: methodLabel(m) }))}
              />
            </Group>
            <Group grow>
              <TextInput label="Reference (optional)" maxLength={100} value={reference} onChange={(e) => setReference(e.currentTarget.value)} />
              <TextInput label="Received on" type="date" max={istToday()} value={day} onChange={(e) => setDay(e.currentTarget.value)} />
            </Group>
            <Button disabled={!(paise > 0) || paise > bill.remainingPaise || !day || day > istToday()} loading={record.isPending} onClick={() => record.mutate(undefined)}>
              Record receipt
            </Button>
          </>
        )}
      </Stack>
    </Modal>
  );
}
