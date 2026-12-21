import { useQuery } from '@tanstack/react-query';
import { api } from '../api/client';
import type { AttentionList } from '../api/types';

/** Orders that need someone to step in, checked every 15 seconds on every page. */
export const useAttention = () =>
  useQuery({
    queryKey: ['attention'],
    queryFn: () => api.get<AttentionList>('/v1/admin/attention'),
    refetchInterval: 15_000,
    // Keeps checking while the panel is in a background tab: that is when an alert matters most.
    refetchIntervalInBackground: true,
    staleTime: 5_000,
  });

/** Three short rising beeps. Browsers allow it once the person has clicked anywhere on the page. */
export function beep(): void {
  try {
    const ctx = new AudioContext();
    for (const [i, hz] of [660, 880, 1100].entries()) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.frequency.value = hz;
      gain.gain.value = 0.15;
      osc.connect(gain).connect(ctx.destination);
      osc.start(ctx.currentTime + i * 0.2);
      osc.stop(ctx.currentTime + i * 0.2 + 0.15);
    }
    setTimeout(() => void ctx.close(), 1500);
  } catch {
    // No sound here; the badge and message still show.
  }
}
