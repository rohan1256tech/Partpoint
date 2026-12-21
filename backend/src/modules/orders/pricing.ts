/**
 * Order money maths. Pure functions over integer paise, so they are easy to test and audit.
 * Prices are GST-inclusive (they are capped by MRP, which is inclusive by law).
 */

export interface OrderTotals {
  subtotalPaise: number;
  discountPaise: number;
  deliveryFeePaise: number;
  totalPaise: number;
}

/** Totals of one order; the discount never exceeds the subtotal. */
export function orderTotals(subtotalPaise: number, discountPaise: number, deliveryFeePaise: number): OrderTotals {
  const discount = Math.min(discountPaise, subtotalPaise);
  return { subtotalPaise, discountPaise: discount, deliveryFeePaise, totalPaise: subtotalPaise - discount + deliveryFeePaise };
}

/**
 * Splits `total` across `weights` proportionally (largest-remainder method), so the parts
 * are whole paise and always add up to exactly `total`.
 */
export function allocate(total: number, weights: readonly number[]): number[] {
  const sum = weights.reduce((a, b) => a + b, 0);
  if (sum === 0 || total === 0) return weights.map(() => 0);
  const exact = weights.map((w) => (total * w) / sum);
  const parts = exact.map(Math.floor);
  let rest = total - parts.reduce((a, b) => a + b, 0);
  const order = exact.map((e, i) => ({ i, frac: e - Math.floor(e) })).sort((a, b) => b.frac - a.frac || a.i - b.i);
  for (const { i } of order) {
    if (rest-- <= 0) break;
    parts[i] = (parts[i] as number) + 1;
  }
  return parts;
}

/**
 * What the wholesaler owes the platform for an order, before the delivery fee: commission on the
 * goods, less the coupon (a coupon is the platform's cost, so the wholesaler is not out of pocket).
 * Negative when the coupon is larger than the commission.
 */
export function commissionFor(totals: Pick<OrderTotals, 'subtotalPaise' | 'discountPaise'>, bps: number): number {
  return Math.round((totals.subtotalPaise * bps) / 10_000) - totals.discountPaise;
}

export interface CouponTerms {
  discountType: 'percent' | 'flat';
  /** Basis points when percent, paise when flat. */
  discountValue: number;
  maxDiscountPaise: number | null;
}

/** Discount for a subtotal; never more than the subtotal. */
export function couponDiscount(c: CouponTerms, subtotalPaise: number): number {
  const raw =
    c.discountType === 'percent' ? Math.floor((subtotalPaise * c.discountValue) / 10_000) : c.discountValue;
  const capped = c.maxDiscountPaise !== null ? Math.min(raw, c.maxDiscountPaise) : raw;
  return Math.max(0, Math.min(capped, subtotalPaise));
}
