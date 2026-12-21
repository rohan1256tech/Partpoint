import { MantineProvider } from '@mantine/core';
import { Notifications } from '@mantine/notifications';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import type { AttentionList } from '../api/types';
import { AttentionBell } from './AttentionBell';

afterEach(() => vi.unstubAllGlobals());

it('announces each stuck order once, and counts them', async () => {
  const order = { id: 'o1', orderNumber: 'RZ-20261221-000001', kind: 'no_rider', retailer: 'Sharma Mobile', wholesaler: 'Hub', since: '2026-12-21T05:00:00Z' } as const;
  let list: AttentionList = { orders: [order], pendingProducts: 0, pendingStockChanges: 0 };
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(JSON.stringify(list), { status: 200, headers: { 'content-type': 'application/json' } })),
  );
  const client = new QueryClient();
  render(
    <MantineProvider>
      <Notifications />
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <AttentionBell />
        </MemoryRouter>
      </QueryClientProvider>
    </MantineProvider>,
  );
  expect(await screen.findByText('No rider has taken it')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: '1 orders need attention' })).toBeInTheDocument();

  list = { ...list, orders: [order, { ...order, id: 'o2', orderNumber: 'RZ-20261221-000002', kind: 'shop_waiting' }] };
  await client.invalidateQueries({ queryKey: ['attention'] });
  expect(await screen.findByText('Shop has not answered')).toBeInTheDocument();
  await waitFor(() => expect(screen.getAllByText('No rider has taken it')).toHaveLength(1)); // not announced again
});
