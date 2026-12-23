import { Alert, Badge, Button, Card, Group, Loader, SegmentedControl, Stack, Text, TextInput, Title } from '@mantine/core';
import { IconReplace } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api, errorMessage } from '../../api/client';
import type { Replacement } from '../../api/types';
import { EmptyState } from '../../components/EmptyState';
import { ZoomImage } from '../../components/ZoomImage';
import { dateTime, humanize } from '../../lib/format';
import { useAction } from '../../lib/mutations';

const COLORS: Record<Replacement['status'], string> = {
  requested: 'orange',
  approved: 'blue',
  completed: 'green',
  rejected: 'red',
  cancelled: 'gray',
};

/**
 * Replacement requests for delivered orders. The shop normally decides; the admin sees all of them
 * and can decide one the shop has not answered.
 */
export function ReplacementsPage() {
  const [status, setStatus] = useState<string>('requested');
  const { data, isLoading, error } = useQuery({
    queryKey: ['replacements', status],
    queryFn: () => api.get<{ items: Replacement[] }>(`/v1/admin/replacements${status === 'all' ? '' : `?status=${status}`}`),
    refetchInterval: 30_000,
  });
  const items = data?.items ?? [];

  return (
    <Stack>
      <Title order={2}>Replacements</Title>
      <Text c="dimmed" size="sm">
        Retailers ask for a replacement after delivery. The shop approves or rejects it. An approved request becomes a free order that goes
        through packing and delivery as usual, and the rider takes back the faulty parts.
      </Text>
      <SegmentedControl
        w="fit-content"
        value={status}
        onChange={setStatus}
        data={[
          { value: 'requested', label: 'Waiting' },
          { value: 'approved', label: 'Approved' },
          { value: 'completed', label: 'Done' },
          { value: 'rejected', label: 'Rejected' },
          { value: 'all', label: 'All' },
        ]}
      />
      {error && <Alert color="red">{errorMessage(error)}</Alert>}
      {isLoading ? (
        <Loader />
      ) : items.length === 0 ? (
        <EmptyState icon={IconReplace} title="Nothing here">
          Replacement requests appear here when a retailer asks for one.
        </EmptyState>
      ) : (
        items.map((r) => <ReplacementCard key={r.id} r={r} />)
      )}
    </Stack>
  );
}

function ReplacementCard({ r }: { r: Replacement }) {
  const [note, setNote] = useState('');
  const decide = useAction({
    run: (approve: boolean) =>
      api.post<Replacement>(`/v1/admin/replacements/${r.id}/${approve ? 'approve' : 'reject'}`, note.trim() ? { note: note.trim() } : {}),
    success: (_res: Replacement, approve) => (approve ? 'Approved. A free replacement order was sent to the shop' : 'Rejected. The retailer was told why'),
    invalidate: [['replacements'], ['orders']],
  });

  return (
    <Card withBorder radius="md">
      <Stack gap="xs">
        <Group justify="space-between">
          <Group gap="xs">
            <Text fw={700}>Order #{r.orderNumber}</Text>
            <Badge variant="light" color={COLORS[r.status]}>
              {humanize(r.status)}
            </Badge>
          </Group>
          <Text size="xs" c="dimmed">
            Asked {dateTime(r.createdAt)}
          </Text>
        </Group>
        <Text size="sm">
          <b>{r.retailer.shopName}</b> asked <b>{r.wholesaler.businessName}</b> to replace:
        </Text>
        {r.items.map((i) => (
          <Text key={i.orderItemId} size="sm">
            {i.qty} × {i.productName}
            {i.variantName ? ` (${i.variantName})` : ''}
          </Text>
        ))}
        <Text size="sm" c="dimmed">
          Reason: {r.reason}
        </Text>
        {r.photoUrls.length > 0 && (
          <Group gap="xs">
            {r.photoUrls.map((u) => (
              <ZoomImage key={u} src={u} h={80} w={80} />
            ))}
          </Group>
        )}
        {r.decisionNote && (
          <Text size="sm">
            Note: <i>{r.decisionNote}</i>
          </Text>
        )}
        {r.replacementOrder && (
          <Text size="sm">
            Replacement order #{r.replacementOrder.orderNumber}: {humanize(r.replacementOrder.status)}
          </Text>
        )}
        {r.status === 'requested' && (
          <Group align="flex-end">
            <TextInput flex={1} label="Note (needed to reject)" maxLength={300} value={note} onChange={(e) => setNote(e.currentTarget.value)} />
            <Button color="red" variant="light" disabled={note.trim().length < 3} loading={decide.isPending} onClick={() => decide.mutate(false)}>
              Reject
            </Button>
            <Button loading={decide.isPending} onClick={() => decide.mutate(true)}>
              Approve
            </Button>
          </Group>
        )}
      </Stack>
    </Card>
  );
}
