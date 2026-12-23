import { Button, Group, Text } from '@mantine/core';
import { IconTrash } from '@tabler/icons-react';
import { useState } from 'react';

/** A red Delete button that asks once more, in place, before it runs. */
export function ConfirmDelete({ what, note, onConfirm, loading }: { what: string; note?: string; onConfirm: () => void; loading?: boolean }) {
  const [asking, setAsking] = useState(false);
  if (!asking) {
    return (
      <Button variant="subtle" color="red" leftSection={<IconTrash size={16} />} onClick={() => setAsking(true)}>
        Delete
      </Button>
    );
  }
  return (
    <Group gap="xs" wrap="nowrap">
      <Text size="sm" c="red" fw={600}>
        Delete {what}?{note ? ` ${note}` : ''}
      </Text>
      <Button size="xs" variant="default" onClick={() => setAsking(false)}>
        No
      </Button>
      <Button size="xs" color="red" loading={loading} onClick={onConfirm}>
        Yes, delete
      </Button>
    </Group>
  );
}
