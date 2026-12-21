import type { PendingChange } from '../../api/types';
import { count, units } from '../../lib/format';

/** What a shop asked for: "25 more pieces, rate 450 units". */
export function changeText(c: PendingChange): string {
  return [
    c.addStock > 0 ? `${count(c.addStock)} more pieces` : null,
    c.newPricePaise !== null ? `rate ${units(c.newPricePaise)}` : null,
    c.newMrpPaise !== null ? `MRP ${units(c.newMrpPaise)}` : null,
  ]
    .filter(Boolean)
    .join(', ');
}
