import { Alert, Badge, Button, Group, Stack, Text, TextInput } from '@mantine/core';
import { useState } from 'react';
import { api } from '../../api/client';
import type { OrderDetail, PayLaterState } from '../../api/types';
import { date, rupees } from '../../lib/format';
import { useAction } from '../../lib/mutations';

const STATES: Record<PayLaterState, [string, string]> = {
  not_due: ['Not delivered yet', 'gray'],
  due: ['To be settled', 'blue'],
  overdue: ['Overdue', 'red'],
  paid: ['Settled', 'green'],
  cancelled: ['Cancelled', 'gray'],
};

export function PayLaterBadge({ state }: { state: PayLaterState }) {
  const [label, color] = STATES[state];
  return (
    <Badge variant="light" color={color}>
      {label}
    </Badge>
  );
}

/** What is open on a Settle Later order, and the way back to a normal order while it waits. */
export function PayLaterInfo({ o, invalidate }: { o: OrderDetail; invalidate: string[][] }) {
  const [changing, setChanging] = useState(false);
  const [reason, setReason] = useState('');
  const change = useAction({
    run: () => api.post(`/v1/admin/pay-later/bills/${o.id}/switch-to-normal`, { reason }),
    success: 'Changed to settling directly',
    invalidate: [...invalidate, ['pay-later']],
    onDone: () => setChanging(false),
  });
  const p = o.payLater;
  if (!p) return null;
  return (
    <Alert color={p.state === 'overdue' ? 'red' : 'violet'} title="Settle Later order">
      <Stack gap="xs">
        <Group gap="xs">
          <PayLaterBadge state={p.state} />
          <Text size="sm">
            {p.dueAt ? `Due ${date(p.dueAt)}` : `Due ${p.dueDays} days after delivery`} · {rupees(p.paidPaise)} settled, {rupees(p.remainingPaise)} left
          </Text>
        </Group>
        {o.status === 'placed' && (
          <>
            {changing ? (
              <Group align="flex-end">
                <TextInput
                  flex={1}
                  label="The retailer must agree to settle directly. What did they say?"
                  maxLength={500}
                  value={reason}
                  onChange={(e) => setReason(e.currentTarget.value)}
                />
                <Button size="xs" color="orange" disabled={!reason.trim()} loading={change.isPending} onClick={() => change.mutate(undefined)}>
                  Change
                </Button>
                <Button size="xs" variant="default" onClick={() => setChanging(false)}>
                  Cancel
                </Button>
              </Group>
            ) : (
              <Button size="xs" variant="default" w="fit-content" onClick={() => setChanging(true)}>
                Change to settling directly
              </Button>
            )}
          </>
        )}
      </Stack>
    </Alert>
  );
}
