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
import type { CreditAccount, CreditPayment, Page, PayLaterBill, PayLaterTotals, UserListItem } from '../../api/types';
import { PayLaterBadge } from '../orders/PayLaterInfo';
import { date, dateTime, humanize, istToday, rupees } from '../../lib/format';
import { useAction } from '../../lib/mutations';

const REFRESH = [['pay-later'], ['orders'], ['order']];
const toPaise = (v: string | number) => Math.round(Number(v) * 100);

function Total({ label, paise, color }: { label: string; paise: number; color?: string }) {
  return (
    <Paper p="lg" withBorder>
      <Text size="sm" c="dimmed">
        {label}
      </Text>
      <Text fz={26} fw={800} c={paise > 0 ? color : undefined}>
        {rupees(paise)}
      </Text>
    </Paper>
  );
}

/** Retailers' Pay Later credit, bills and payments. Retailers owe the money to Sakshay Connect. */
export function PayLaterPage() {
  const [tab, setTab] = useState<'bills' | 'accounts'>('bills');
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
        <Title order={2}>Pay Later</Title>
        <Button leftSection={<IconPlus size={16} />} onClick={() => setEditing('new')}>
          New account
        </Button>
      </Group>
      <SimpleGrid cols={{ base: 1, sm: 3 }}>
        <Total label="Owed by retailers (all orders)" paise={totals.owedPaise} />
        <Total label="Delivered, not yet due" paise={totals.duePaise} />
        <Total label="Overdue" paise={totals.overduePaise} color="red" />
      </SimpleGrid>
      <SegmentedControl
        w="fit-content"
        value={tab}
        onChange={(v) => setTab(v as typeof tab)}
        data={[
          { value: 'bills', label: 'Bills and payments' },
          { value: 'accounts', label: `Accounts (${items.length})` },
        ]}
      />
      {tab === 'bills' ? <Bills accounts={items} /> : <Accounts items={items} onEdit={setEditing} />}
      {editing && <AccountModal account={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
    </Stack>
  );
}

function Accounts({ items, onEdit }: { items: CreditAccount[]; onEdit: (a: CreditAccount) => void }) {
  if (items.length === 0) {
    return <Alert color="blue">No accounts yet. Link a retailer to a wholesaler to let them use Pay Later.</Alert>;
  }
  return (
    <Table.ScrollContainer minWidth={800}>
      <Table verticalSpacing="xs">
        <Table.Thead>
          <Table.Tr>
            <Table.Th>Retailer</Table.Th>
            <Table.Th>Wholesaler</Table.Th>
            <Table.Th>Credit used</Table.Th>
            <Table.Th ta="right">Overdue</Table.Th>
            <Table.Th>Days to pay</Table.Th>
            <Table.Th>Status</Table.Th>
            <Table.Th />
          </Table.Tr>
        </Table.Thead>
        <Table.Tbody>
          {items.map((a) => (
            <Table.Tr key={a.id}>
              <Table.Td fw={600}>{a.retailer.shopName}</Table.Td>
              <Table.Td>{a.wholesaler.businessName}</Table.Td>
              <Table.Td miw={180}>
                <Text size="sm">
                  {rupees(a.usedPaise)} of {rupees(a.creditLimitPaise)}
                </Text>
                <Progress
                  size="sm"
                  mt={4}
                  value={a.creditLimitPaise ? Math.min(100, (a.usedPaise / a.creditLimitPaise) * 100) : 100}
                  color={a.usedPaise >= a.creditLimitPaise ? 'red' : 'teal'}
                />
              </Table.Td>
              <Table.Td ta="right" c={a.overduePaise > 0 ? 'red' : 'dimmed'}>
                {rupees(a.overduePaise)}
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
  const [limit, setLimit] = useState<string | number>(account ? account.creditLimitPaise / 100 : '');
  const [days, setDays] = useState<string | number>(account?.dueDays ?? 15);
  const [active, setActive] = useState(account?.isActive ?? true);

  const save = useAction({
    run: () => {
      const terms = { creditLimitPaise: toPaise(limit), dueDays: Number(days) };
      return account
        ? api.patch(`/v1/admin/pay-later/accounts/${account.id}`, { ...terms, isActive: active })
        : api.post('/v1/admin/pay-later/accounts', { retailerId, wholesalerId, ...terms });
    },
    success: account ? 'Account updated' : 'Account created',
    invalidate: REFRESH,
    onDone: onClose,
  });
  const ready = limit !== '' && (account ? Number(limit) >= 0 : Number(limit) >= 1) && Number(days) >= 1 && (account || (retailerId && wholesalerId));

  return (
    <Modal opened onClose={onClose} title={account ? `${account.retailer.shopName} and ${account.wholesaler.businessName}` : 'New Pay Later account'}>
      <Stack>
        {!account && (
          <>
            <UserPicker role="retailer" value={retailerId} onChange={setRetailerId} />
            <UserPicker role="wholesaler" value={wholesalerId} onChange={setWholesalerId} />
          </>
        )}
        <NumberInput label="Credit limit" prefix="₹" min={0} max={10_000_000} decimalScale={2} thousandSeparator="," thousandsGroupStyle="lakh" value={limit} onChange={setLimit} />
        <NumberInput
          label="Days to pay after delivery"
          description="For new orders. Existing bills keep their due dates."
          min={1}
          max={365}
          allowDecimal={false}
          value={days}
          onChange={setDays}
        />
        {account && (
          <Switch
            label="Can be used for new orders"
            description="Turning this off does not cancel existing bills."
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
            { value: 'open', label: 'Unpaid' },
            { value: 'overdue', label: 'Overdue' },
            { value: 'paid', label: 'Paid' },
            { value: 'all', label: 'All' },
          ]}
        />
        <Select
          placeholder="All accounts"
          aria-label="Account"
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
      {bills.data?.items.length === 0 && <Alert color="blue">No bills here.</Alert>}
      {bills.data?.hasMore && <Alert color="orange">Only the first 500 bills are shown. Choose an account to see the rest. The totals above include every bill.</Alert>}
      {!!bills.data?.items.length && (
        <Table.ScrollContainer minWidth={900}>
          <Table verticalSpacing="xs">
            <Table.Thead>
              <Table.Tr>
                <Table.Th>Order</Table.Th>
                <Table.Th>Retailer</Table.Th>
                <Table.Th>Wholesaler</Table.Th>
                <Table.Th ta="right">Total</Table.Th>
                <Table.Th ta="right">Left to pay</Table.Th>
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
                  <Table.Td ta="right">{rupees(b.totalPaise)}</Table.Td>
                  <Table.Td ta="right" fw={600}>
                    {rupees(b.remainingPaise)}
                  </Table.Td>
                  <Table.Td>{b.dueAt ? date(b.dueAt) : `${b.dueDays} days after delivery`}</Table.Td>
                  <Table.Td>
                    <PayLaterBadge state={b.state} />
                  </Table.Td>
                  <Table.Td>
                    <Button size="xs" variant="default" onClick={() => setOpen(b)}>
                      Payments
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
    success: 'Payment recorded',
    invalidate: REFRESH,
    onDone: done,
  });
  const voidPayment = useAction({
    run: (id: string) => api.post<PayLaterBill>(`/v1/admin/pay-later/payments/${id}/void`, { reason }),
    success: 'Payment cancelled',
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
            {rupees(bill.paidPaise)} paid of {rupees(bill.totalPaise)}. <b>{rupees(bill.remainingPaise)} left.</b>
          </Text>
        </Group>

        {payments.error && <Alert color="red">{errorMessage(payments.error)}</Alert>}
        {payments.data?.items.map((p) => (
          <Paper key={p.id} withBorder p="sm">
            <Group justify="space-between">
              <div>
                <Text fw={600} td={p.voidedAt ? 'line-through' : undefined}>
                  {rupees(p.amountPaise)} · {humanize(p.method)}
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
                  Cancel payment
                </Button>
              )}
            </Group>
            {voiding === p.id && (
              <Group mt="sm" align="flex-end">
                <TextInput flex={1} label="Why is this payment wrong?" maxLength={500} value={reason} onChange={(e) => setReason(e.currentTarget.value)} />
                <Button color="red" disabled={!reason.trim()} loading={voidPayment.isPending} onClick={() => voidPayment.mutate(p.id)}>
                  Cancel payment
                </Button>
                <Button variant="default" onClick={() => setVoiding(null)}>
                  Keep
                </Button>
              </Group>
            )}
          </Paper>
        ))}

        {!delivered && bill.state !== 'cancelled' && <Alert color="blue">You can record payments once the order is delivered.</Alert>}
        {delivered && bill.remainingPaise > 0 && (
          <>
            <Group grow>
              <NumberInput
                label="Amount received"
                prefix="₹"
                min={0}
                decimalScale={2}
                thousandSeparator=","
                thousandsGroupStyle="lakh"
                value={amount}
                onChange={setAmount}
                error={paise > bill.remainingPaise ? 'More than is left to pay' : undefined}
              />
              <Select
                label="Paid by"
                allowDeselect={false}
                value={method}
                onChange={(v) => setMethod(v ?? 'upi')}
                data={['upi', 'cash', 'bank_transfer', 'cheque', 'other'].map((m) => ({ value: m, label: m === 'upi' ? 'UPI' : humanize(m) }))}
              />
            </Group>
            <Group grow>
              <TextInput label="Reference (optional)" maxLength={100} value={reference} onChange={(e) => setReference(e.currentTarget.value)} />
              <TextInput label="Received on" type="date" max={istToday()} value={day} onChange={(e) => setDay(e.currentTarget.value)} />
            </Group>
            <Button disabled={!(paise > 0) || paise > bill.remainingPaise || !day || day > istToday()} loading={record.isPending} onClick={() => record.mutate(undefined)}>
              Record payment
            </Button>
          </>
        )}
      </Stack>
    </Modal>
  );
}
