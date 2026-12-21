import { MantineProvider } from '@mantine/core';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { PercentInput, UnitsInput } from './MoneyInput';

const wrap = (ui: React.ReactNode) => render(<MantineProvider>{ui}</MantineProvider>);

describe('money inputs', () => {
  it('turns units typed by the admin into integer paise', async () => {
    const onPaise = vi.fn();
    wrap(<UnitsInput label="Fee" paise={null} onPaise={onPaise} />);
    await userEvent.type(screen.getByLabelText('Fee'), '123.45');
    expect(onPaise).toHaveBeenLastCalledWith(12_345);
  });

  it('shows stored paise as units with Indian grouping', () => {
    wrap(<UnitsInput label="Fee" paise={12_345_600} onPaise={() => {}} />);
    expect(screen.getByLabelText('Fee')).toHaveValue('1,23,456 units');
  });

  it('turns a percentage into basis points', async () => {
    const onBps = vi.fn();
    wrap(<PercentInput label="Commission" bps={null} onBps={onBps} />);
    await userEvent.type(screen.getByLabelText('Commission'), '5.5');
    expect(onBps).toHaveBeenLastCalledWith(550);
  });

  it('reports an emptied field as null', async () => {
    const onPaise = vi.fn();
    wrap(<UnitsInput label="Cap" paise={5_000} onPaise={onPaise} />);
    await userEvent.clear(screen.getByLabelText('Cap'));
    expect(onPaise).toHaveBeenLastCalledWith(null);
  });
});
