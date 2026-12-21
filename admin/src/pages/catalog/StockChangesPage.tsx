import { Alert, Badge, Button, Group, Loader, Paper, SegmentedControl, Stack, Text, TextInput, Title } from '@mantine/core';
import { IconChecklist } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api, errorMessage } from '../../api/client';
import type { StockChange } from '../../api/types';
import { EmptyState } from '../../components/EmptyState';
import { Thumb } from '../../components/Thumb';
import { count, dateTime, points } from '../../lib/format';
import { useAction } from '../../lib/mutations';
import { changeText } from './changeText';

/** More stock and new points that shops asked for on published products. Less stock applies by itself. */
export function StockChangesPage() {
  const [status, setStatus] = useState<'pending' | 'done'>('pending');
  const list = useQuery({
    queryKey: ['stock-changes', status],
    queryFn: () => api.get<{ items: StockChange[] }>('/v1/admin/stock-changes', { status }),
    refetchInterval: 30_000,
  });
  const items = list.data?.items ?? [];
  return (
    <Stack>
      <Title order={2}>Stock approvals</Title>
      <Text size="sm" c="dimmed">
        Shops keep their own stock. Extra stock and new points on published products go live once you approve them.
      </Text>
      <SegmentedControl
        w="fit-content"
        value={status}
        onChange={(v) => setStatus(v as typeof status)}
        data={[
          { value: 'pending', label: 'To approve' },
          { value: 'done', label: 'Decided' },
        ]}
      />
      {list.error && <Alert color="red">{errorMessage(list.error)}</Alert>}
      {list.isLoading ? (
        <Loader />
      ) : items.length === 0 ? (
        <EmptyState icon={IconChecklist} title={status === 'pending' ? 'Nothing to approve' : 'Nothing decided yet'}>
          Requests appear here when a shop adds stock or changes the points.
        </EmptyState>
      ) : (
        items.map((c) => <ChangeCard key={c.id} c={c} />)
      )}
    </Stack>
  );
}

function ChangeCard({ c }: { c: StockChange }) {
  const [reason, setReason] = useState<string | null>(null);
  const decide = useAction({
    run: (kind: 'approve' | 'reject') =>
      api.post(`/v1/admin/stock-changes/${c.id}/${kind}`, kind === 'reject' ? { reason: reason?.trim() } : {}),
    success: (_r, kind) => (kind === 'approve' ? 'Approved: live in the shop now' : 'Sent back to the shop'),
    invalidate: [['stock-changes'], ['attention'], ['products'], ['product']],
  });
  return (
    <Paper withBorder p="md">
      <Group justify="space-between" align="flex-start" wrap="nowrap">
        <Group wrap="nowrap" align="flex-start">
          <Thumb src={c.product.thumbnailUrl} size={44} />
          <div>
            <Text fw={600}>
              {c.product.name} · {c.variant.name}
            </Text>
            <Text size="sm" c="dimmed">
              {c.shop.name} · {dateTime(c.decidedAt ?? c.createdAt)}
            </Text>
            <Text mt={4}>{changeText(c)}</Text>
            {c.status === 'pending' && (
              <Text size="xs" c="dimmed">
                Now: {count(c.variant.stockQty)} pieces, {points(c.variant.pricePaise)}, list {points(c.variant.mrpPaise)}
              </Text>
            )}
            {c.reason && (
              <Text size="sm" c="red">
                {c.reason}
              </Text>
            )}
          </div>
        </Group>
        {c.status === 'pending' ? (
          <Group gap="xs" wrap="nowrap">
            <Button size="xs" color="green" loading={decide.isPending} onClick={() => decide.mutate('approve')}>
              Approve
            </Button>
            <Button size="xs" variant="default" onClick={() => setReason(reason === null ? '' : null)}>
              Reject
            </Button>
          </Group>
        ) : (
          <Badge variant="light" color={c.status === 'approved' ? 'green' : 'red'}>
            {c.status === 'approved' ? 'Approved' : 'Rejected'}
          </Badge>
        )}
      </Group>
      {reason !== null && c.status === 'pending' && (
        <Group mt="sm" align="flex-end">
          <TextInput flex={1} label="Why? The shop sees this." maxLength={500} value={reason} onChange={(e) => setReason(e.currentTarget.value)} />
          <Button color="red" disabled={!reason.trim()} loading={decide.isPending} onClick={() => decide.mutate('reject')}>
            Reject
          </Button>
        </Group>
      )}
    </Paper>
  );
}
