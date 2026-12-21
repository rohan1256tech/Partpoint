/**
 * Fixes from the December 2026 code review, and the changes that came with them: coupons from
 * cancelled orders, the password lockout surviving restarts, rider pay per order and deleting
 * announcements.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { users } from '../src/db/schema.js';
import { api, catalogProduct, createTestApp, pack, resetDb, signIn, type TestContext } from './helpers.js';

let t: TestContext;
let http: ReturnType<typeof api>;
let admin: string;
let wholesaler: { id: string; token: string };
let retailer: { id: string; token: string };
let rider: { id: string; token: string };
let charger: string;
let addressId: string;

beforeEach(async () => {
  t = await createTestApp();
  await resetDb(t.db);
  http = api(t);
  admin = (await signIn(t, 'admin')).token;
  wholesaler = await signIn(t, 'wholesaler', { name: 'Bharat Spares' });
  retailer = await signIn(t, 'retailer');
  rider = await signIn(t, 'delivery', { name: 'Raju' });

  const categoryId = (await http.post('/v1/admin/categories', admin, { name: 'Chargers' })).json().id;
  charger = (await catalogProduct(http, admin, { wholesalerId: wholesaler.id, categoryId, name: 'Fast Charger', variants: [{ name: 'White', mrpPaise: 45_000, pricePaise: 38_000, stockQty: 100 }] })).variantId;
  addressId = (
    await http.post('/v1/me/addresses', retailer.token, {
      contactName: 'Ravi', contactPhone: '9876543210', line1: 'Shop 4, Gandhi Market', city: 'Nashik', state: 'Maharashtra', pincode: '422001',
    })
  ).json().id;
});
afterEach(async () => {
  await t.close();
});

async function order(lines: [string, number][], couponCode?: string): Promise<string> {
  for (const [v, qty] of lines) await http.put(`/v1/cart/items/${v}`, retailer.token, { qty });
  const res = await http.post('/v1/orders', retailer.token, { addressId, idempotencyKey: `k-${Math.random()}`, ...(couponCode ? { couponCode } : {}) });
  if (res.statusCode !== 201) throw new Error(`order: ${res.statusCode} ${res.body}`);
  return res.json().orders[0].id;
}

describe('coupons', () => {
  it('gives a coupon back when its order is cancelled, but not while any part is live', async () => {
    await http.post('/v1/admin/coupons', admin, { code: 'WELCOME10', discountType: 'percent', discountValue: 1_000, perUserLimit: 1 });
    const first = await order([[charger, 2]], 'WELCOME10');
    // Still live: used up.
    await http.put(`/v1/cart/items/${charger}`, retailer.token, { qty: 2 });
    expect((await http.get('/v1/cart?couponCode=WELCOME10', retailer.token)).json().couponError).toBe('You have already used this coupon');

    expect((await http.post(`/v1/orders/${first}/cancel`, retailer.token, {})).statusCode).toBe(200);
    const cart = (await http.get('/v1/cart?couponCode=WELCOME10', retailer.token)).json();
    expect(cart.coupon?.code).toBe('WELCOME10');
    const listed = (await http.get('/v1/admin/coupons', admin)).json().items.find((c: { code: string }) => c.code === 'WELCOME10');
    expect(listed.timesUsed).toBe(0);
  });
});

describe('password lockout', () => {
  it('is kept in the database, so a restart does not reset it', async () => {
    await t.db.update(users).set({ username: 'ravi.shop' }).where(eq(users.id, retailer.id));
    const login = (ctx: TestContext) =>
      ctx.app.inject({ method: 'POST', url: '/v1/auth/login/password', payload: { login: 'ravi.shop', password: 'wrong-password', app: 'partpoint', deviceId: 'device-guess-1' } });
    for (let i = 0; i < 10; i++) expect((await login(t)).statusCode).toBe(401);
    const restarted = await createTestApp();
    try {
      expect((await login(restarted)).json().code).toBe('TOO_MANY_LOGINS');
    } finally {
      await restarted.close();
    }
  });
});

describe('rider pay per order', () => {
  async function packed(): Promise<string> {
    const id = await order([[charger, 2]]);
    await pack(http, wholesaler.token, id);
    return id;
  }


  it('defaults to the setting, and can be raised until a rider takes the job', async () => {
    await http.patch('/v1/admin/settings', admin, { deliveryEarningPaise: 2_000 });
    await http.put('/v1/me/push-token', rider.token, { token: 'rider-device-token-0000000001' });
    const id = await packed();
    expect((await http.get(`/v1/admin/orders/${id}`, admin)).json().riderPayPaise).toBe(2_000);
    expect((await http.get('/v1/delivery/jobs', rider.token)).json().items[0].earningPaise).toBe(2_000);
    expect((await http.get(`/v1/wholesaler/orders/${id}`, wholesaler.token)).json().riderPayPaise).toBeNull();
    await t.pushes();
    t.push.sent.length = 0;

    const raised = await http.put(`/v1/admin/orders/${id}/rider-pay`, admin, { riderPayPaise: 6_000 });
    expect(raised.statusCode, raised.body).toBe(200);
    expect(raised.json().riderPayPaise).toBe(6_000);
    await t.pushes();
    expect(t.push.titlesFor('rider-device-token-0000000001')).toEqual(['New delivery · 60 points']);

    await http.post(`/v1/delivery/jobs/${id}/take`, rider.token);
    expect((await http.put(`/v1/admin/orders/${id}/rider-pay`, admin, { riderPayPaise: 7_000 })).json().code).toBe('RIDER_ALREADY_CHOSEN');
  });

  it('withdraws open offers when the packed order is cancelled', async () => {
    await http.put('/v1/me/push-token', rider.token, { token: 'rider-device-token-0000000001' });
    const id = await packed();
    await t.pushes();
    await http.post(`/v1/admin/orders/${id}/cancel`, admin, { reason: 'Shop closed' });
    await t.pushes();
    expect(t.push.sent.filter((p) => p.message.silent).map((p) => p.message.data)).toContainEqual({ type: 'job_gone', orderId: id });
  });
});

describe('announcements', () => {
  it('can be deleted: gone from the history and withdrawn from phones', async () => {
    await http.put('/v1/me/push-token', retailer.token, { token: 'retailer-device-token-000001' });
    const sent = (await http.post('/v1/admin/announcements', admin, { audience: 'retailer', title: 'Diwali offers', body: 'Big savings this week' })).json();
    await t.pushes();
    expect(t.push.sent.find((p) => p.message.title === 'Diwali offers')?.message.data).toEqual({ type: 'announcement', announcementId: sent.id });

    expect((await http.del(`/v1/admin/announcements/${sent.id}`, admin)).statusCode).toBe(204);
    expect((await http.get('/v1/admin/announcements', admin)).json().items).toEqual([]);
    await t.pushes();
    expect(t.push.sent.filter((p) => p.message.silent).map((p) => p.message.data)).toEqual([{ type: 'announcement_gone', announcementId: sent.id }]);
    expect((await http.del(`/v1/admin/announcements/${sent.id}`, admin)).statusCode).toBe(404);
  });
});
