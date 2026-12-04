/**
 * Fixes from the December 2026 code review, and the changes that came with them: coupons from
 * cancelled orders, all-or-nothing cancellation of split orders, wholesaler hand-backs, the
 * password lockout surviving restarts, prices hidden from wholesalers, rider pay per order and
 * deleting announcements.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { auditLogs, users } from '../src/db/schema.js';
import { api, catalogProduct, createTestApp, forward, resetDb, signIn, supply, type TestContext } from './helpers.js';

let t: TestContext;
let http: ReturnType<typeof api>;
let admin: string;
let wholesaler: { id: string; token: string };
let wholesaler2: { id: string; token: string };
let retailer: { id: string; token: string };
let rider: { id: string; token: string };
let charger: string;
let cable: string;
let addressId: string;

beforeEach(async () => {
  t = await createTestApp();
  await resetDb(t.db);
  http = api(t);
  admin = (await signIn(t, 'admin')).token;
  wholesaler = await signIn(t, 'wholesaler', { name: 'Bharat Spares' });
  wholesaler2 = await signIn(t, 'wholesaler', { name: 'Shree Traders' });
  retailer = await signIn(t, 'retailer');
  rider = await signIn(t, 'delivery', { name: 'Raju' });

  const categoryId = (await http.post('/v1/admin/categories', admin, { name: 'Chargers' })).json().id;
  charger = (await catalogProduct(http, admin, { categoryId, name: 'Fast Charger', variants: [{ name: 'White', mrpPaise: 45_000, pricePaise: 38_000 }] })).variantId;
  cable = (await catalogProduct(http, admin, { categoryId, name: 'USB-C Cable', variants: [{ name: '1m', mrpPaise: 30_000, pricePaise: 25_000 }] })).variantId;
  await supply(http, wholesaler.token, charger, 34_000, 100);
  await supply(http, wholesaler2.token, cable, 21_000, 100);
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

/** One checkout split across both wholesalers: charger part, cable part. */
async function splitOrder(): Promise<[string, string]> {
  const id = await order([[charger, 1], [cable, 1]]);
  const items = (await http.get(`/v1/admin/orders/${id}`, admin)).json().items as { id: string; variantId: string }[];
  const res = await http.post(`/v1/admin/orders/${id}/forward`, admin, {
    assignments: items.map((i) => ({ itemId: i.id, wholesalerId: i.variantId === charger ? wholesaler.id : wholesaler2.id })),
  });
  expect(res.statusCode, res.body).toBe(200);
  const sibling = res.json().siblings[0].id as string;
  return [id, sibling];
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

describe('split orders', () => {
  it('a retailer cancels every part of a split checkout together', async () => {
    const [a, b] = await splitOrder();
    const res = await http.post(`/v1/orders/${b}/cancel`, retailer.token, {});
    expect(res.statusCode, res.body).toBe(200);
    for (const id of [a, b]) expect((await http.get(`/v1/orders/${id}`, retailer.token)).json().status).toBe('cancelled');
    // Stock went back to both wholesalers.
    for (const w of [wholesaler, wholesaler2]) {
      const items = (await http.get('/v1/wholesaler/catalog', w.token)).json().items as { myStockQty: number | null }[];
      expect(items.map((p) => p.myStockQty).filter((q) => q !== null && q > 0)).toEqual([100]);
    }
  });

  it('refuses when one part is already being packed, and cancels nothing', async () => {
    const [a, b] = await splitOrder();
    await http.post(`/v1/wholesaler/orders/${a}/accept`, wholesaler.token);
    const res = await http.post(`/v1/orders/${b}/cancel`, retailer.token, {});
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe('ORDER_PARTLY_PROCESSED');
    expect((await http.get(`/v1/orders/${b}`, retailer.token)).json().status).toBe('forwarded');
  });
});

describe('wholesaler hand-back', () => {
  it('is recorded in the audit log', async () => {
    const id = await order([[charger, 2]]);
    await forward(http, admin, id, wholesaler.id);
    expect((await http.post(`/v1/wholesaler/orders/${id}/reject`, wholesaler.token, { reason: 'Out of stock' })).statusCode).toBe(200);
    const [row] = await t.db.select().from(auditLogs).where(and(eq(auditLogs.action, 'order.hand_back'), eq(auditLogs.entityId, id)));
    expect(row?.data).toMatchObject({ from: 'forwarded', reason: 'Out of stock' });
    expect(row?.actorId).toBe(wholesaler.id);
    // The admin sees it marked as handed back.
    expect((await http.get('/v1/admin/orders?status=placed', admin)).json().items[0]).toMatchObject({ id, handedBack: true });
    expect((await http.get(`/v1/admin/orders/${id}`, admin)).json().handedBack).toBe(true);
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

describe('prices are hidden from wholesalers', () => {
  it('shows a wholesaler only what they are paid', async () => {
    const id = await order([[charger, 2]]);
    await forward(http, admin, id, wholesaler.id);
    const detail = (await http.get(`/v1/wholesaler/orders/${id}`, wholesaler.token)).json();
    expect(detail).toMatchObject({ totalPaise: 68_000, subtotalPaise: 68_000, discountPaise: 0, deliveryFeePaise: 0, supplyTotalPaise: 68_000 });
    expect(detail.items[0]).toMatchObject({ unitPricePaise: 34_000, lineTotalPaise: 68_000 });
    expect(JSON.stringify(detail)).not.toMatch(/38000|76000/);
    const list = (await http.get('/v1/wholesaler/orders', wholesaler.token)).json().items;
    expect(list[0].totalPaise).toBe(68_000);
    // The retailer still sees Partpoint's prices.
    expect((await http.get(`/v1/orders/${id}`, retailer.token)).json().subtotalPaise).toBe(76_000);
  });

  it('leaves Partpoint prices out of the wholesaler catalog and closes the retail catalog to them', async () => {
    const page = (await http.get('/v1/wholesaler/catalog', wholesaler.token)).json();
    expect(page.items.every((p: { minPricePaise: unknown }) => p.minPricePaise === null)).toBe(true);
    const product = (await http.get(`/v1/wholesaler/catalog/${page.items[0].id}`, wholesaler.token)).json();
    expect(product.variants[0].pricePaise).toBeUndefined();
    expect(product.variants[0].mrpPaise).toBeGreaterThan(0);
    expect((await http.get('/v1/products', wholesaler.token)).statusCode).toBe(403);
    expect((await http.get('/v1/products', retailer.token)).statusCode).toBe(200);
  });
});

describe('rider pay per order', () => {
  async function packed(riderPayPaise?: number): Promise<string> {
    const id = await order([[charger, 2]]);
    const res = await http.post(`/v1/admin/orders/${id}/forward`, admin, { wholesalerId: wholesaler.id, ...(riderPayPaise !== undefined ? { riderPayPaise } : {}) });
    expect(res.statusCode, res.body).toBe(200);
    await http.post(`/v1/wholesaler/orders/${id}/accept`, wholesaler.token);
    await http.post(`/v1/wholesaler/orders/${id}/pack`, wholesaler.token);
    return id;
  }

  it('is set when forwarding, offered to riders, and paid on delivery', async () => {
    await http.patch('/v1/admin/settings', admin, { deliveryEarningPaise: 2_000 });
    const id = await packed(4_500);
    expect((await http.get(`/v1/admin/orders/${id}`, admin)).json().riderPayPaise).toBe(4_500);
    expect((await http.get('/v1/delivery/jobs', rider.token)).json().items[0].earningPaise).toBe(4_500);
    expect((await http.get(`/v1/wholesaler/orders/${id}`, wholesaler.token)).json().riderPayPaise).toBeNull();
  });

  it('defaults to the setting, and can be raised until a rider takes the job', async () => {
    await http.patch('/v1/admin/settings', admin, { deliveryEarningPaise: 2_000 });
    await http.put('/v1/me/push-token', rider.token, { token: 'rider-device-token-0000000001' });
    const id = await packed();
    expect((await http.get(`/v1/admin/orders/${id}`, admin)).json().riderPayPaise).toBe(2_000);
    await t.pushes();
    t.push.sent.length = 0;

    const raised = await http.put(`/v1/admin/orders/${id}/rider-pay`, admin, { riderPayPaise: 6_000 });
    expect(raised.statusCode, raised.body).toBe(200);
    expect(raised.json().riderPayPaise).toBe(6_000);
    await t.pushes();
    expect(t.push.titlesFor('rider-device-token-0000000001')).toEqual(['New delivery · Earn ₹60']);

    await http.post(`/v1/delivery/jobs/${id}/take`, rider.token);
    expect((await http.put(`/v1/admin/orders/${id}/rider-pay`, admin, { riderPayPaise: 7_000 })).json().code).toBe('RIDER_ALREADY_CHOSEN');
  });

  it('withdraws open offers when the packed order is cancelled', async () => {
    await http.put('/v1/me/push-token', rider.token, { token: 'rider-device-token-0000000001' });
    const id = await packed(3_000);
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
