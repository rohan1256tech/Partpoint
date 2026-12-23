import type { PendingChange } from '../../api/types';
import { count, rupees } from '../../lib/format';

/** What a shop asked for: "25 more pieces, new price ₹450". */
export function changeText(c: PendingChange): string {
  return [
    c.addStock > 0 ? `${count(c.addStock)} more pieces` : null,
    c.newPricePaise !== null ? `new price ${rupees(c.newPricePaise)}` : null,
    c.newMrpPaise !== null ? `list price ${rupees(c.newMrpPaise)}` : null,
  ]
    .filter(Boolean)
    .join(', ');
}
