import { Alert, Button, Group, Loader, NumberInput, Paper, Stack, Text, Title } from '@mantine/core';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api, errorMessage } from '../../api/client';
import type { PlatformSettings } from '../../api/types';
import { PercentInput, UnitsInput } from '../../components/MoneyInput';
import { units } from '../../lib/format';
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

  return (
    <Stack maw={560}>
      <Title order={2}>Settings</Title>
      <Text size="sm" c="dimmed">
        Changes apply to orders placed from now on. Existing orders keep their numbers. 1 unit = ₹1.
      </Text>
      <Paper withBorder p="md" radius="md">
        <Stack>
          <PercentInput
            label="Rabzo commission"
            description="Share of the goods in each delivered order that the shop owes Rabzo. Coupons are taken off it."
            max={50}
            bps={form.commissionBps}
            onBps={(b) => setForm({ ...form, commissionBps: b ?? 0 })}
          />
          <UnitsInput
            label="Delivery fee per order"
            description="Added to each order. The shop receives it with the order and owes it to Rabzo."
            max={1000}
            paise={form.deliveryFeePaise}
            onPaise={(p) => setForm({ ...form, deliveryFeePaise: p ?? 0 })}
          />
          <UnitsInput
            label="Rider units per delivery"
            description={`What a rider receives for each delivered order${form.deliveryFeePaise ? ` (delivery fee: ${units(form.deliveryFeePaise)})` : ''}.`}
            max={1000}
            paise={form.deliveryEarningPaise}
            onPaise={(p) => setForm({ ...form, deliveryEarningPaise: p ?? 0 })}
          />
          <UnitsInput
            label="Minimum order"
            description="Smallest order from one shop, before coupons and the delivery fee. At least 500 units."
            max={100000}
            paise={form.minOrderPaise}
            onPaise={(p) => setForm({ ...form, minOrderPaise: p ?? 50_000 })}
          />
          <NumberInput
            label="Minutes to find a rider"
            description="Riders are alerted again and again. After this many minutes the order also shows as needing your attention."
            min={1}
            max={60}
            allowDecimal={false}
            value={form.riderSearchMinutes}
            onChange={(v) => setForm({ ...form, riderSearchMinutes: Math.min(60, Math.max(1, Number(v) || 5)) })}
          />
          <Group justify="flex-end">
            <Button variant="default" disabled={!dirty} onClick={() => setForm(saved)}>
              Reset
            </Button>
            <Button disabled={!dirty} loading={save.isPending} onClick={() => save.mutate(form)}>
              Save
            </Button>
          </Group>
        </Stack>
      </Paper>
    </Stack>
  );
}
