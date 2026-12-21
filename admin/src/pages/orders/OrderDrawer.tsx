import {
  Alert,
  Button,
  Divider,
  Drawer,
  Group,
  Loader,
  Select,
  SimpleGrid,
  Stack,
  Table,
  Text,
  Textarea,
  Timeline,
} from '@mantine/core';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api, errorMessage } from '../../api/client';
import type { DeliveryPartner, OrderDetail } from '../../api/types';
import { dateTime, points } from '../../lib/format';
import { PointsInput } from '../../components/MoneyInput';
import { useAction } from '../../lib/mutations';
import { OrderStatusBadge } from './OrderStatusBadge';
import { ADMIN_CANCELLABLE, ASSIGNABLE, ATTENTION_LABEL, ORDER_STATUS_LABEL, SETTLE_LABEL, WRONG_CODES_SHOWN } from './orderStatus';
import { PayLaterInfo } from './PayLaterInfo';

export function OrderDrawer({ orderId: initialId, onClose }: { orderId: string | null; onClose: () => void }) {
  // Following a link to another part of a split order replaces the drawer's order.
  const [jumpTo, setJumpTo] = useState<{ from: string | null; to: string } | null>(null);
  const orderId = jumpTo && jumpTo.from === initialId ? jumpTo.to : initialId;
  const detail = useQuery({
    queryKey: ['order', orderId],
    queryFn: () => api.get<OrderDetail>(`/v1/admin/orders/${orderId}`),
    enabled: !!orderId,
    // Stays current while open: wholesalers and riders move orders along from their phones.
    refetchInterval: 20_000,
  });
  const o = detail.data;

  return (
    <Drawer opened={!!orderId} onClose={onClose} position="right" size="xl" title={o ? `Order ${o.orderNumber}` : 'Order'}>
      {detail.error && <Alert color="red">{errorMessage(detail.error)}</Alert>}
      {detail.isLoading || !o ? <Loader /> : <OrderBody o={o} onOpen={(id) => setJumpTo({ from: initialId, to: id })} />}
    </Drawer>
  );
}

function OrderBody({ o, onOpen }: { o: OrderDetail; onOpen: (id: string) => void }) {
  const invalidate = [['orders'], ['order'], ['dashboard'], ['delivery-partners'], ['attention']];
  return (
    <Stack>
      <Group justify="space-between">
        <Group>
          <OrderStatusBadge status={o.status} />
          <Text size="sm" c="dimmed">
            Placed {dateTime(o.createdAt)}
          </Text>
        </Group>
      </Group>
      {o.siblings.length > 0 && (
        <Alert color="blue" variant="light" title="Split order">
          <Text size="sm">An older order that was split across wholesalers. Other parts:</Text>
          <Group gap="xs" mt={4}>
            {o.siblings.map((s) => (
              <Button key={s.id} size="compact-xs" variant="default" onClick={() => onOpen(s.id)}>
                {s.orderNumber} · <OrderStatusBadge status={s.status} />
              </Button>
            ))}
          </Group>
        </Alert>
      )}
      {o.attention && (
        <Alert color="red" title={ATTENTION_LABEL[o.attention]}>
          {o.attention === 'shop_waiting'
            ? `Call ${o.wholesaler?.businessName ?? 'the shop'}${o.pickup?.phone ? ` on ${o.pickup.phone}` : ''}, or cancel the order so the retailer can choose another shop.`
            : 'Choose a rider below. The order moves to them at once.'}
        </Alert>
      )}
      {o.cancelReason && (
        <Alert color="gray" title={o.cancelledBy === 'wholesaler' ? 'Not accepted by the shop' : 'Cancelled'}>
          {o.cancelReason}
        </Alert>
      )}

      <SimpleGrid cols={{ base: 1, sm: 2 }}>
        <Party title="Retailer (deliver to)">
          <Text size="sm" fw={600}>
            {o.retailer.shopName}
          </Text>
          <Text size="sm">
            {o.address.contactName} · {o.address.contactPhone}
          </Text>
          <Text size="sm" c="dimmed">
            {[o.address.line1, o.address.line2, o.address.landmark].filter(Boolean).join(', ')}
            <br />
            {o.address.city}, {o.address.state} {o.address.pincode}
          </Text>
        </Party>
        <Party title="Wholesaler (pick up from)">
          <Text size="sm" fw={600} c={o.wholesaler ? undefined : 'dimmed'}>
            {o.wholesaler?.businessName ?? 'None'}
          </Text>
          {o.pickup && (
            <Text size="sm" c="dimmed">
              {o.pickup.addressLine}
              <br />
              {o.pickup.city}, {o.pickup.state} {o.pickup.pincode}
              {o.distanceKm != null && ` · ${o.distanceKm} km from the retailer`}
              {o.pickup.phone && (
                <>
                  <br />
                  {o.pickup.phone}
                </>
              )}
            </Text>
          )}
        </Party>
      </SimpleGrid>

      <Table fz="sm">
        <Table.Thead>
          <Table.Tr>
            <Table.Th>Item</Table.Th>
            <Table.Th ta="right">Qty</Table.Th>
            <Table.Th ta="right">Points</Table.Th>
            <Table.Th ta="right">Total</Table.Th>
          </Table.Tr>
        </Table.Thead>
        <Table.Tbody>
          {o.items.map((i) => (
            <Table.Tr key={i.id}>
              <Table.Td>
                {i.productName}
                <Text size="xs" c="dimmed">
                  {i.variantName}
                </Text>
              </Table.Td>
              <Table.Td ta="right">{i.qty}</Table.Td>
              <Table.Td ta="right">{points(i.unitPricePaise)}</Table.Td>
              <Table.Td ta="right">{points(i.lineTotalPaise)}</Table.Td>
            </Table.Tr>
          ))}
        </Table.Tbody>
      </Table>
      <Stack gap={2} align="flex-end">
        <Money label="Subtotal" paise={o.subtotalPaise} />
        {o.discountPaise > 0 && <Money label="Discount" paise={-o.discountPaise} />}
        {o.deliveryFeePaise > 0 && <Money label="Delivery" paise={o.deliveryFeePaise} />}
        <Money label="Total" paise={o.totalPaise} bold />
        {o.commissionPaise !== null && <Money label="Rabzo share" paise={o.commissionPaise} dimmed />}
      </Stack>
      <SettleInfo o={o} />
      <PayLaterInfo o={o} invalidate={invalidate} />
      {o.arriving && (
        <Text fw={600} c="orange">
          The delivery partner is almost at the shop
        </Text>
      )}

      <Divider />
      <DeliverySection o={o} invalidate={invalidate} />

      <Divider />
      <Text fw={600}>Timeline</Text>
      <Timeline bulletSize={14} lineWidth={2} active={o.timeline.length - 1}>
        {o.timeline.map((e, idx) => {
          // A second event in the same status (e.g. the rider accepting) is titled by what happened.
          const repeat = idx > 0 && o.timeline[idx - 1]?.status === e.status && !!e.note;
          return (
            <Timeline.Item key={idx} title={repeat ? e.note : ORDER_STATUS_LABEL[e.status]}>
              <Text size="xs" c="dimmed">
                {dateTime(e.at)}
              </Text>
              {e.note && !repeat && <Text size="sm">{e.note}</Text>}
            </Timeline.Item>
          );
        })}
      </Timeline>

      {ADMIN_CANCELLABLE.includes(o.status) && <CancelSection o={o} invalidate={invalidate} />}
    </Stack>
  );
}

/** How the retailer settles with the shop, and where the amount is now. */
function SettleInfo({ o }: { o: OrderDetail }) {
  if (!o.paymentMethod || o.paymentMethod === 'pay_later') return null; // PayLaterInfo shows those
  const state = o.settledAt
    ? `The shop confirmed it has ${points(o.totalPaise)} (${dateTime(o.settledAt)})`
    : o.collectedAt
      ? `${o.deliveryPartner?.name ?? 'The rider'} collected ${points(o.totalPaise)} (${dateTime(o.collectedAt)}) and still has to hand it to the shop`
      : o.paymentMethod === 'on_delivery'
        ? `The rider collects ${points(o.totalPaise)} at the door for the shop`
        : 'The retailer and the shop settle this between themselves';
  return (
    <Text size="sm" c={o.collectedAt && !o.settledAt ? 'orange' : 'dimmed'}>
      <b>{SETTLE_LABEL[o.paymentMethod]}.</b> {state}.
    </Text>
  );
}

function minutesSince(iso: string | undefined): number | null {
  return iso ? Math.floor((Date.now() - new Date(iso).getTime()) / 60_000) : null;
}

function DeliverySection({ o, invalidate }: { o: OrderDetail; invalidate: string[][] }) {
  const [partnerId, setPartnerId] = useState<string | null>(null);
  const partners = useQuery({
    queryKey: ['delivery-partners', 'available'],
    queryFn: () => api.get<{ items: DeliveryPartner[] }>('/v1/admin/delivery-partners', { available: 'true' }),
    enabled: ASSIGNABLE.includes(o.status),
  });
  const assign = useAction({
    run: () => api.post<OrderDetail>(`/v1/admin/orders/${o.id}/assign`, { deliveryPartnerId: partnerId }),
    success: (r: OrderDetail) => `Assigned to ${r.deliveryPartner?.name ?? 'rider'}`,
    invalidate,
    onDone: () => setPartnerId(null),
  });
  const resetOtp = useAction({
    run: () => api.post<OrderDetail>(`/v1/admin/orders/${o.id}/reset-delivery-otp`),
    success: 'Delivery code unlocked',
    invalidate,
  });
  const wrongCodes = (o.deliveryOtpAttempts ?? 0) >= WRONG_CODES_SHOWN;
  // Rider pay can change until a rider has the job; raising it on a packed order re-offers it.
  const payEditable = !o.deliveryPartner && ['placed', 'forwarded', 'accepted', 'packed'].includes(o.status);
  const [pay, setPay] = useState<number | null>(null);
  const setRiderPay = useAction({
    run: () => api.put<OrderDetail>(`/v1/admin/orders/${o.id}/rider-pay`, { riderPayPaise: pay }),
    success: (r: OrderDetail) =>
      r.status === 'packed' && (pay ?? 0) > (o.riderPayPaise ?? 0) ? 'Rider points raised. Riders were told again' : 'Rider points updated',
    invalidate,
    onDone: () => setPay(null),
  });
  const waitingMin = o.status === 'packed' && !o.deliveryPartner ? minutesSince(o.timeline.findLast((e) => e.status === 'packed')?.at) : null;

  return (
    <Stack gap="xs">
      <Text fw={600}>Delivery</Text>
      {o.deliveryPartner ? (
        <Text size="sm">
          {o.deliveryPartner.name}
          {o.deliveryPartner.phone ? ` · ${o.deliveryPartner.phone}` : ''} ·{' '}
          {o.deliveryAccepted ? 'accepted the job' : 'has not accepted yet'}
        </Text>
      ) : (
        <Text size="sm" c="dimmed">
          {o.status === 'packed'
            ? 'Offered to every available rider in the delivery app; the first to take it gets it. You can also assign one yourself.'
            : 'No rider assigned.'}
        </Text>
      )}
      {waitingMin !== null && waitingMin >= 10 && !o.attention && (
        <Alert color="orange" title={`No rider has taken it for ${waitingMin} minutes`}>
          Assign a rider yourself, or raise the rider points to offer it again.
        </Alert>
      )}
      {o.riderPayPaise != null && (
        <Group align="flex-end" gap="sm">
          {payEditable ? (
            <>
              <PointsInput label="Rider points" paise={pay ?? o.riderPayPaise} onPaise={(p) => setPay(p ?? 0)} w={160} />
              <Button
                variant="default"
                onClick={() => setRiderPay.mutate(undefined)}
                disabled={pay === null || pay === o.riderPayPaise}
                loading={setRiderPay.isPending}
              >
                Save
              </Button>
            </>
          ) : (
            <Text size="sm">The rider receives {points(o.riderPayPaise)} for this delivery</Text>
          )}
        </Group>
      )}
      {wrongCodes && (
        <Alert color="orange" title="Wrong delivery codes">
          The rider entered a wrong code {o.deliveryOtpAttempts} times. After too many, only you can unlock it. Check with the retailer first.
          <Group mt="xs">
            <Button size="xs" color="orange" onClick={() => resetOtp.mutate(undefined)} loading={resetOtp.isPending}>
              Unlock code
            </Button>
          </Group>
        </Alert>
      )}
      {ASSIGNABLE.includes(o.status) && (
        <Group align="flex-end">
          <Select
            label={o.deliveryPartner ? 'Move to another rider' : 'Assign a rider'}
            placeholder={partners.isLoading ? 'Loading…' : 'Choose an available rider'}
            data={(partners.data?.items ?? [])
              .filter((p) => p.id !== o.deliveryPartner?.id)
              .map((p) => ({
                value: p.id,
                label: `${p.name}${p.vehicleNumber ? ` (${p.vehicleNumber})` : ''} · ${p.activeDeliveries} active`,
              }))}
            value={partnerId}
            onChange={setPartnerId}
            nothingFoundMessage="No riders are online"
            searchable
            w={320}
          />
          <Button onClick={() => assign.mutate(undefined)} disabled={!partnerId} loading={assign.isPending}>
            {o.deliveryPartner ? 'Reassign' : 'Assign'}
          </Button>
        </Group>
      )}
    </Stack>
  );
}

function CancelSection({ o, invalidate }: { o: OrderDetail; invalidate: string[][] }) {
  const [reason, setReason] = useState('');
  const cancel = useAction({
    run: () => api.post<OrderDetail>(`/v1/admin/orders/${o.id}/cancel`, { reason: reason.trim() }),
    success: 'Order cancelled; stock returned',
    invalidate,
    onDone: () => setReason(''),
  });
  return (
    <>
      <Divider />
      <Stack gap="xs">
        <Textarea
          label="Cancel this order"
          description="The retailer, the wholesaler and any assigned rider are notified. The wholesaler's stock goes back on sale."
          placeholder="Reason"
          value={reason}
          maxLength={500}
          onChange={(e) => setReason(e.currentTarget.value)}
        />
        <Group>
          <Button color="red" variant="light" disabled={!reason.trim()} onClick={() => cancel.mutate(undefined)} loading={cancel.isPending}>
            Cancel order
          </Button>
        </Group>
      </Stack>
    </>
  );
}

function Party({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <Stack gap={2}>
      <Text size="xs" c="dimmed" tt="uppercase" fw={600}>
        {title}
      </Text>
      {children}
    </Stack>
  );
}

function Money({ label, paise, bold, dimmed }: { label: string; paise: number; bold?: boolean; dimmed?: boolean }) {
  return (
    <Group gap="lg" justify="flex-end">
      <Text size="sm" c={dimmed ? 'dimmed' : undefined}>
        {label}
      </Text>
      <Text size="sm" fw={bold ? 700 : undefined} c={dimmed ? 'dimmed' : undefined} w={120} ta="right" style={{ fontVariantNumeric: 'tabular-nums' }}>
        {points(paise)}
      </Text>
    </Group>
  );
}
