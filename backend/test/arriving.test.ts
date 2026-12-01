import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { orders } from '../src/db/schema.js';
import { deliveryOtp } from '../src/modules/orders/delivery-otp.js';
import { api, catalogProduct, createTestApp, forward, resetDb, signIn, supply, testEnv, type TestContext } from './helpers.js';

let t: TestContext;
let http: ReturnType<typeof api>;
let admin: string;
let retailer: { id: string; token: string };
let rider: { id: string; token: string };
let orderId: string;

const arrive = (token = rider.token) => http.post(`/v1/delivery/orders/${orderId}/arriving`, token);
const step = (path: string, body?: object) => http.post(`/v1/delivery/orders/${orderId}/${path}`, rider.token, body);
const seen = async () => (await http.get(`/v1/orders/${orderId}`, retailer.token)).json();
/** The "almost there" alerts sent since this was called. */
const watchAlerts = () => {
  const spy = vi.spyOn(t.app.notifications, 'notifyUsers');
  return () => spy.mock.calls.filter(([, m]) => m.title === 'Your order is almost there');
};

// A full delivery through the real API, up to the rider having accepted the job.
beforeEach(async () => {
  t = await createTestApp();
  await resetDb(t.db);
  http = api(t);
  admin = (await signIn(t, 'admin')).token;
  retailer = await signIn(t, 'retailer');
  const wholesaler = await signIn(t, 'wholesaler');
  rider = await signIn(t, 'delivery');
  const categoryId = (await http.post('/v1/admin/categories', admin, { name: 'Batteries' })).json().id;
  const { variantId } = await catalogProduct(http, admin, {
    categoryId,
    name: 'Battery',
    variants: [{ name: 'Std', mrpPaise: 200_000, pricePaise: 100_000 }],
  });
  await supply(http, wholesaler.token, variantId, 80_000, 10);
  const address = await http.post('/v1/me/addresses', retailer.token, {
    contactName: 'Ravi',
    contactPhone: '9876543210',
    line1: 'Shop 4',
    city: 'Pune',
    state: 'Maharashtra',
    pincode: '411001',
  });
  await http.put(`/v1/cart/items/${variantId}`, retailer.token, { qty: 1 });
  const placed = await http.post('/v1/orders', retailer.token, { addressId: address.json().id, idempotencyKey: 'arriving-test' });
  orderId = placed.json().orders[0].id;
  await forward(http, admin, orderId, wholesaler.id);
  for (const action of ['accept', 'pack']) {
    const res = await http.post(`/v1/wholesaler/orders/${orderId}/${action}`, wholesaler.token);
    expect(res.statusCode, res.body).toBe(200);
  }
  await http.patch('/v1/delivery/availability', rider.token, { isAvailable: true });
  const taken = await http.post(`/v1/delivery/jobs/${orderId}/take`, rider.token);
  expect(taken.statusCode, taken.body).toBe(200);
});

describe('"I\'m almost there"', () => {
  it('works only while the order is out for delivery, and clears on delivery', async () => {
    const alerts = watchAlerts();
    expect((await arrive()).statusCode).toBe(409);
    expect((await step('pickup')).statusCode).toBe(200);
    expect((await arrive()).statusCode).toBe(409);
    expect((await step('out-for-delivery')).statusCode).toBe(200);
    expect((await seen()).arriving).toBe(false);
    expect(alerts()).toHaveLength(0);

    expect((await arrive()).json()).toMatchObject({ id: orderId, arriving: true });
    expect((await seen()).arriving).toBe(true);
    expect((await http.get(`/v1/admin/orders/${orderId}`, admin)).json().arriving).toBe(true);

    const otp = deliveryOtp(testEnv().OTP_SECRET, orderId);
    expect((await step('deliver', { otp })).statusCode).toBe(200);
    expect(await seen()).toMatchObject({ status: 'delivered', arriving: false });
    expect((await arrive()).statusCode).toBe(409);
    expect(alerts()).toHaveLength(1);
  });

  it('tells only the retailer, once, even when tapped several times together', async () => {
    await step('pickup');
    await step('out-for-delivery');
    const alerts = watchAlerts();
    const taps = await Promise.all([arrive(), arrive(), arrive()]);
    expect(taps.map((r) => r.statusCode)).toEqual([200, 200, 200]);
    expect(alerts()).toHaveLength(1);
    const [to, message] = alerts()[0] as NonNullable<ReturnType<typeof alerts>[0]>;
    expect(to).toEqual([retailer.id]);
    expect(message.data).toMatchObject({ orderId });
    expect(message.body).toContain('any payment you agreed');
    // The code must never appear on a locked screen. (The order number may contain the same digits.)
    expect(message.body.replace(/SC-\d+-\d+/, '')).not.toContain(deliveryOtp(testEnv().OTP_SECRET, orderId));
  });

  it('cannot be used by anyone except the order’s own rider', async () => {
    await step('pickup');
    await step('out-for-delivery');
    const alerts = watchAlerts();
    const other = await signIn(t, 'delivery');
    expect((await arrive(other.token)).statusCode).toBe(404);
    expect((await arrive(retailer.token)).statusCode).toBe(403);
    expect((await arrive(admin)).statusCode).toBe(403);
    expect(alerts()).toHaveLength(0);
    const [row] = await t.db.select().from(orders).where(eq(orders.id, orderId));
    expect(row?.arrivingNotifiedAt).toBeNull();
  });
});
