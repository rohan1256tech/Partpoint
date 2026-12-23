import type { OrderStatus } from './orders.service.js';

/** Minutes assumed for steps the platform does not measure yet. */
const ACCEPT_MIN = 5; // shop answers a new order
const FIND_RIDER_MIN = 10; // a rider takes the job after packing
const TO_SHOP_MIN = 10; // rider rides to the shop and collects the parcel
const DEFAULT_TRAVEL_MIN = 20; // shop to retailer when either has no location
const ARRIVING_MIN = 3; // rider said "almost there"

export interface EtaInput {
  status: OrderStatus;
  createdAt: Date;
  /** When the order reached each status, latest first wins (e.g. reassigned). */
  reached: Partial<Record<OrderStatus, Date>>;
  arriving: boolean;
  distanceKm: number | null;
  packMinutes: number;
  riderSpeedKmh: number;
  now?: Date;
}

/**
 * When the order should reach the retailer, like the arrival time in food and grocery apps. Each
 * stage starts from when the order actually got there and adds typical times for what is left, so
 * the estimate moves as the order moves. Never in the past: a late order shows "in a few minutes".
 * Null once the order is delivered or cancelled.
 */
export function estimateDelivery(e: EtaInput): Date | null {
  const now = e.now ?? new Date();
  const travel = e.distanceKm === null ? DEFAULT_TRAVEL_MIN : Math.max(5, Math.ceil((e.distanceKm / e.riderSpeedKmh) * 60));
  const at = (s: OrderStatus) => e.reached[s] ?? now;

  let from: Date;
  let minutes: number;
  switch (e.status) {
    case 'placed':
    case 'forwarded':
      from = e.createdAt;
      minutes = ACCEPT_MIN + e.packMinutes + FIND_RIDER_MIN + TO_SHOP_MIN + travel;
      break;
    case 'accepted':
      from = at('accepted');
      minutes = e.packMinutes + FIND_RIDER_MIN + TO_SHOP_MIN + travel;
      break;
    case 'packed':
      from = at('packed');
      minutes = FIND_RIDER_MIN + TO_SHOP_MIN + travel;
      break;
    case 'assigned':
      from = at('assigned');
      minutes = TO_SHOP_MIN + travel;
      break;
    case 'picked_up':
      from = at('picked_up');
      minutes = travel + 2;
      break;
    case 'out_for_delivery':
      from = e.arriving ? now : at('out_for_delivery');
      minutes = e.arriving ? ARRIVING_MIN : travel;
      break;
    default:
      return null;
  }
  const planned = from.getTime() + minutes * 60_000;
  return new Date(Math.max(planned, now.getTime() + 2 * 60_000));
}
