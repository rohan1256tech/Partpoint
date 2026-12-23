import { Alert, Button, Group, Loader, NumberInput, Paper, Stack, Text, Title } from '@mantine/core';
import { useQuery } from '@tanstack/react-query';
import { type ReactNode, useState } from 'react';
import { api, errorMessage } from '../../api/client';
import type { PlatformSettings } from '../../api/types';
import { PercentInput, MoneyInput } from '../../components/MoneyInput';
import { useAction } from '../../lib/mutations';

/** Platform-wide settings. Changes apply to new orders only; placed orders keep their amounts. */
export function SettingsPage() {
  // Not refreshed on a timer: a new copy would throw away what is being typed.
  const { data, isLoading, error } = useQuery({
    queryKey: ['settings'],
    queryFn: () => api.get<PlatformSettings>('/v1/admin/settings'),
    refetchInterval: false,
    refetchOnWindowFocus: false,
  });
  if (error) return <Alert color="red">{errorMessage(error)}</Alert>;
  if (isLoading || !data) return <Loader />;
  // Keyed on the saved values, so the form starts again from them after a save.
  return <SettingsForm key={JSON.stringify(data)} saved={data} />;
}

function SettingsForm({ saved }: { saved: PlatformSettings }) {
  const [form, setForm] = useState<PlatformSettings>(saved);

  const save = useAction({
    run: (s: PlatformSettings) => api.patch<PlatformSettings>('/v1/admin/settings', s),
    success: 'Settings saved',
    invalidate: [['settings']],
  });

  const dirty = JSON.stringify(form) !== JSON.stringify(saved);

  const number = (key: Exclude<keyof PlatformSettings, 'commissionBps'>, label: string, description: string, min: number, max: number, suffix: string) => (
    <WholeNumber label={label} description={description} min={min} max={max} suffix={suffix} value={form[key]} onChange={(n) => setForm({ ...form, [key]: n })} />
  );

  return (
    <Stack maw={640}>
      <Title order={2}>Settings</Title>
      <Text size="sm" c="dimmed">
        Every default the apps use is here. Prices and shares apply to orders placed from now on; time limits apply at once.
      </Text>

      <Section title="Orders and prices">
        <MoneyInput
          label="Minimum order"
          description="Smallest order from one shop, before coupons and delivery. 0 = no minimum."
          max={100000}
          paise={form.minOrderPaise}
          onPaise={(p) => setForm({ ...form, minOrderPaise: p ?? 0 })}
        />
        <MoneyInput
          label="Delivery fee per order"
          description="Added to each order. The shop receives them with the order and owes them to Rabzo. 0 = free delivery."
          max={1000}
          paise={form.deliveryFeePaise}
          onPaise={(p) => setForm({ ...form, deliveryFeePaise: p ?? 0 })}
        />
        <PercentInput
          label="Rabzo share"
          description="Part of the goods in each delivered order that the shop owes Rabzo. Coupons are taken off it."
          max={50}
          bps={form.commissionBps}
          onBps={(b) => setForm({ ...form, commissionBps: b ?? 0 })}
        />
        {number('settleLaterDays', 'Days to settle later', 'Filled in when you create a shop pair. You can change it for each pair.', 1, 365, 'days')}
      </Section>

      <Section title="Shops">
        {number('shopWaitMinutes', 'Time for a shop to answer', 'After this, a new order shows as needing your attention.', 1, 240, 'minutes')}
        {number('packMinutes', 'Time to pack an order', 'Used for the arrival time retailers see while tracking.', 1, 240, 'minutes')}
        {number('lowStockPieces', 'Low stock from', 'Wholesalers see a product as low on stock at this many pieces or fewer.', 0, 1000, 'pieces')}
      </Section>

      <Section title="Riders">
        <MoneyInput
          label="Rider pay per delivery"
          description="What a rider receives for each delivered order."
          max={1000}
          paise={form.deliveryEarningPaise}
          onPaise={(p) => setForm({ ...form, deliveryEarningPaise: p ?? 0 })}
        />
        {number('maxActiveDeliveries', 'Deliveries at the same time', 'The most one rider can have at once.', 1, 20, 'deliveries')}
        {number('riderSearchMinutes', 'Time to find a rider', 'After this, a packed order also shows as needing your attention.', 1, 60, 'minutes')}
        {number('offerRepeatMinutes', 'Ring riders again every', 'Until somebody takes the order.', 1, 30, 'minutes')}
        {number('offerStopMinutes', 'Stop ringing after', 'The order stays in the riders’ list after this.', 5, 240, 'minutes')}
        {number('riderWaitMinutes', 'Time for a chosen rider to accept', 'After this, an order you assigned shows as needing your attention.', 1, 60, 'minutes')}
        {number('riderSpeedKmh', 'Rider speed', 'Average speed in the city, used for the arrival time retailers see.', 5, 80, 'km/h')}
        {number('deliveryCodeTries', 'Tries for the delivery code', 'Wrong codes a rider can enter before only you can unlock the order.', 3, 20, 'tries')}
      </Section>

      <Section title="Replacements">
        {number('replacementWindowHours', 'Time to ask for a replacement', 'Counted from delivery. 0 turns replacements off.', 0, 720, 'hours')}
      </Section>

      <Group justify="flex-end">
        <Button variant="default" disabled={!dirty} onClick={() => setForm(saved)}>
          Reset
        </Button>
        <Button disabled={!dirty} loading={save.isPending} onClick={() => save.mutate(form)}>
          Save
        </Button>
      </Group>
    </Stack>
  );
}

interface WholeNumberProps {
  label: string;
  description: string;
  min: number;
  max: number;
  suffix: string;
  value: number;
  onChange: (n: number) => void;
}

/** Lets the admin clear the box and type; a number outside the limits is dropped when they leave it. */
function WholeNumber({ min, max, suffix, value, onChange, description, ...props }: WholeNumberProps) {
  const [typing, setTyping] = useState<string | number | null>(null);
  return (
    <NumberInput
      {...props}
      description={`${description} (${min} to ${max})`}
      suffix={` ${suffix}`}
      allowDecimal={false}
      allowNegative={false}
      value={typing ?? value}
      onChange={(v) => {
        setTyping(v);
        if (v !== '' && Number(v) >= min && Number(v) <= max) onChange(Number(v));
      }}
      onBlur={() => setTyping(null)}
    />
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Paper withBorder p="md" radius="md">
      <Stack>
        <Text fw={600}>{title}</Text>
        {children}
      </Stack>
    </Paper>
  );
}
