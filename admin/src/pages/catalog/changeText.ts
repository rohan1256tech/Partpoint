import type { PendingChange } from '../../api/types';
import { count, points } from '../../lib/format';

/** What a shop asked for: "25 more pieces, new points 450". */
export function changeText(c: PendingChange): string {
  return [
    c.addStock > 0 ? `${count(c.addStock)} more pieces` : null,
    c.newPricePaise !== null ? `new points ${points(c.newPricePaise)}` : null,
    c.newMrpPaise !== null ? `list points ${points(c.newMrpPaise)}` : null,
  ]
    .filter(Boolean)
    .join(', ');
}
