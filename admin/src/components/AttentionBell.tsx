import { ActionIcon, Button, Indicator, Popover, Stack, Text, UnstyledButton } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { IconBell } from '@tabler/icons-react';
import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { beep, useAttention } from '../lib/attention';
import { dateTime } from '../lib/format';
import { ATTENTION_LABEL } from '../pages/orders/orderStatus';

const canNotify = () => typeof Notification !== 'undefined';

/** Rings, and shows a message, when an order newly needs the admin; lists everything that does. */
export function AttentionBell() {
  const { data } = useAttention();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [permission, setPermission] = useState(() => (canNotify() ? Notification.permission : 'denied'));
  const seen = useRef<Set<string> | null>(null);
  const orders = data?.orders ?? [];

  useEffect(() => {
    if (!data) return;
    const keys = data.orders.map((o) => `${o.id}:${o.kind}`);
    const fresh = data.orders.filter((o) => !seen.current?.has(`${o.id}:${o.kind}`));
    seen.current = new Set(keys);
    if (fresh.length === 0) return;
    beep();
    for (const o of fresh.slice(0, 3)) {
      const text = `${o.orderNumber} · ${o.wholesaler ?? o.retailer}`;
      notifications.show({ color: 'red', title: ATTENTION_LABEL[o.kind], message: text, autoClose: 15_000 });
      if (document.hidden && canNotify() && Notification.permission === 'granted') {
        const n = new Notification(ATTENTION_LABEL[o.kind], { body: text, tag: `${o.id}:${o.kind}`, icon: '/favicon.svg' });
        n.onclick = () => {
          window.focus();
          void navigate(`/orders?tab=attention&order=${o.id}`);
        };
      }
    }
  }, [data, navigate]);

  return (
    <Popover opened={open} onChange={setOpen} position="bottom-end" width={340} shadow="md">
      <Popover.Target>
        <Indicator disabled={orders.length === 0} label={orders.length} size={18} color="red" processing={orders.length > 0}>
          <ActionIcon variant="default" size="lg" radius="xl" onClick={() => setOpen((o) => !o)} aria-label={`${orders.length} orders need attention`}>
            <IconBell size={18} />
          </ActionIcon>
        </Indicator>
      </Popover.Target>
      <Popover.Dropdown>
        <Stack gap="xs">
          <Text fw={700}>Needs your attention</Text>
          {orders.length === 0 && (
            <Text size="sm" c="dimmed">
              Every order is moving on its own.
            </Text>
          )}
          {orders.slice(0, 6).map((o) => (
            <UnstyledButton key={o.id} component={Link} to={`/orders?tab=attention&order=${o.id}`} onClick={() => setOpen(false)}>
              <Text size="sm" fw={600} c="red">
                {ATTENTION_LABEL[o.kind]}
              </Text>
              <Text size="xs" c="dimmed">
                {o.orderNumber} · {o.wholesaler ?? o.retailer} · since {dateTime(o.since)}
              </Text>
            </UnstyledButton>
          ))}
          {canNotify() && permission === 'default' && (
            <Button size="xs" variant="light" onClick={() => void Notification.requestPermission().then(setPermission)}>
              Alert me when this tab is in the background
            </Button>
          )}
        </Stack>
      </Popover.Dropdown>
    </Popover>
  );
}
