/**
 * December 24 changes: retailers cancel until packing, admins delete catalog entries, tracking shows
 * an arrival estimate, and faulty parts can be replaced after delivery.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { orders, productVariants } from '../src/db/schema.js';
import { deliveryOtp } from '../src/modules/orders/delivery-otp.js';
import { estimateDelivery } from '../src/modules/orders/eta.js';
import { api, catalogProduct, createTestApp, pack, resetDb, signIn, testEnv, type TestContext } from './helpers.js';

let t: TestContext;
let http: ReturnType<typeof api>;
let admin: string;
let shop: { id: string; token: string };
let retailer: { id: string; token: string };
let rider: { id: string; token: string };
let categoryId: string;
let charger: string;
let chargerProduct: string;
let addressId: string;

beforeEach(async () => {
  t = await createTestApp();
  await resetDb(t.db);
  http = api(t);
  admin = (await signIn(t, 'admin')).token;
  shop = await signIn(t, 'wholesaler', { name: 'Bharat Spares' });
  retailer = await signIn(t, 'retailer');
  rider = await signIn(t, 'delivery', { name: 'Raju' });
  categoryId = (await http.post('/v1/admin/categories', admin, { name: 'Chargers' })).json().id;
  const p = await catalogProduct(http, admin, {
    wholesalerId: shop.id,
    categoryId,
    name: 'Fast Charger',
    variants: [{ name: 'White', mrpPaise: 45_000, pricePaise: 38_000, stockQty: 100 }],
  });
  charger = p.variantId;
  chargerProduct = p.productId;
  addressId = (
    await http.post('/v1/me/addresses', retailer.token, {
      contactName: 'Ravi', contactPhone: '9876543210', line1: 'Shop 4, Gandhi Market', city: 'Nashik', state: 'Maharashtra', pincode: '422001',
    })
  ).json().id;
});
afterEach(async () => {
  await t.close();
});

async function order(qty = 2): Promise<string> {
  await http.put(`/v1/cart/items/${charger}`, retailer.token, { qty });
  const res = await http.post('/v1/orders', retailer.token, { addressId, idempotencyKey: `k-${Math.random()}` });
  if (res.statusCode !== 201) throw new Error(`order: ${res.statusCode} ${res.body}`);
  return res.json().orders[0].id;
}

/** Takes a packed order through the rider's steps to delivered. */
async function deliver(id: string) {
  expect((await http.post(`/v1/delivery/jobs/${id}/take`, rider.token)).statusCode).toBe(200);
  expect((await http.post(`/v1/delivery/orders/${id}/pickup`, rider.token)).statusCode).toBe(200);
  expect((await http.post(`/v1/delivery/orders/${id}/out-for-delivery`, rider.token)).statusCode).toBe(200);
  const done = await http.post(`/v1/delivery/orders/${id}/deliver`, rider.token, { otp: deliveryOtp(testEnv().OTP_SECRET, id) });
  expect(done.statusCode, done.body).toBe(200);
}

const stock = async () => (await t.db.select({ s: productVariants.stockQty }).from(productVariants).where(eq(productVariants.id, charger)))[0]?.s;

describe('retailer cancel', () => {
  it('works after the shop accepted, and stops once the order is packed', async () => {
    const a = await order();
    await http.post(`/v1/wholesaler/orders/${a}/accept`, shop.token);
    const cancelled = await http.post(`/v1/orders/${a}/cancel`, retailer.token, { reason: 'Ordered by mistake' });
    expect(cancelled.statusCode, cancelled.body).toBe(200);
    expect(cancelled.json().status).toBe('cancelled');
    expect(await stock()).toBe(100);

    const b = await order();
    await pack(http, shop.token, b);
    const late = await http.post(`/v1/orders/${b}/cancel`, retailer.token, {});
    expect(late.statusCode).toBe(409);
  });
});

describe('admin deletes', () => {
  it('removes a product nobody ordered, and hides one that is in past orders', async () => {
    const spare = await catalogProduct(http, admin, { wholesalerId: shop.id, categoryId, name: 'Spare Cable', variants: [{ name: '1m', mrpPaise: 9_000, pricePaise: 8_000, stockQty: 5 }] });
    expect((await http.del(`/v1/admin/products/${spare.productId}`, admin)).json()).toEqual({ removed: true });
    expect((await http.get(`/v1/admin/products/${spare.productId}`, admin)).statusCode).toBe(404);

    const id = await order();
    expect((await http.del(`/v1/admin/products/${chargerProduct}`, admin)).json()).toEqual({ removed: false });
    const listed = (await http.get('/v1/admin/products', admin)).json().items;
    expect(listed.find((p: { id: string }) => p.id === chargerProduct)).toBeUndefined();
    // The order still shows what was bought.
    expect((await http.get(`/v1/orders/${id}`, retailer.token)).json().items[0].productName).toBe('Fast Charger');
  });

  it('deletes a category only once it holds no live products, and a brand at any time', async () => {
    const blocked = await http.del(`/v1/admin/categories/${categoryId}`, admin);
    expect(blocked.json().code).toBe('CATEGORY_HAS_PRODUCTS');
    await http.del(`/v1/admin/products/${chargerProduct}`, admin);
    expect((await http.del(`/v1/admin/categories/${categoryId}`, admin)).statusCode).toBe(204);
    expect((await http.get('/v1/admin/categories', admin)).json().items).toHaveLength(0);

    const brand = (await http.post('/v1/admin/brands', admin, { name: 'Boat' })).json();
    const other = (await http.post('/v1/admin/categories', admin, { name: 'Cables' })).json().id;
    const p = await catalogProduct(http, admin, { wholesalerId: shop.id, categoryId: other, brandId: brand.id, name: 'Cable', variants: [{ name: '1m', mrpPaise: 9_000, pricePaise: 8_000, stockQty: 5 }] });
    expect((await http.del(`/v1/admin/brands/${brand.id}`, admin)).statusCode).toBe(204);
    expect((await http.get(`/v1/admin/products/${p.productId}`, admin)).json().brand).toBeNull();
  });
});

describe('arrival estimate', () => {
  const base = { createdAt: new Date('2026-12-24T10:00:00Z'), reached: {}, arriving: false, distanceKm: 5, packMinutes: 20, riderSpeedKmh: 20 };

  it('adds the typical time left to when the order reached its stage', () => {
    // Placed at 10:00: 5 accept + 20 pack + 10 find rider + 10 to shop + 15 ride = 11:00.
    const now = new Date('2026-12-24T10:01:00Z');
    expect(estimateDelivery({ ...base, status: 'placed', now })?.toISOString()).toBe('2026-12-24T11:00:00.000Z');
    // Out for delivery at 10:40: 15 min ride.
    const out = estimateDelivery({ ...base, status: 'out_for_delivery', reached: { out_for_delivery: new Date('2026-12-24T10:40:00Z') }, now: new Date('2026-12-24T10:41:00Z') });
    expect(out?.toISOString()).toBe('2026-12-24T10:55:00.000Z');
  });

  it('never shows a time in the past, and stops once delivered', () => {
    const now = new Date('2026-12-24T13:00:00Z');
    expect(estimateDelivery({ ...base, status: 'placed', now })?.toISOString()).toBe('2026-12-24T13:02:00.000Z');
    expect(estimateDelivery({ ...base, status: 'delivered', now })).toBeNull();
  });

  it('is on the order for the retailer while it is on its way', async () => {
    const id = await order();
    const o = (await http.get(`/v1/orders/${id}`, retailer.token)).json();
    expect(Date.parse(o.estimatedDeliveryAt)).toBeGreaterThan(Date.now());
  });
});

describe('replacements', () => {
  async function delivered(): Promise<{ id: string; itemId: string }> {
    const id = await order(3);
    await pack(http, shop.token, id);
    await deliver(id);
    const o = (await http.get(`/v1/orders/${id}`, retailer.token)).json();
    return { id, itemId: o.items[0].id };
  }

  it('runs from request to a free replacement order delivered by a rider', async () => {
    const { id, itemId } = await delivered();
    const before = (await http.get(`/v1/orders/${id}`, retailer.token)).json();
    expect(before.replaceableUntil).not.toBeNull();

    const asked = await http.post(`/v1/orders/${id}/replacement`, retailer.token, { items: [{ orderItemId: itemId, qty: 1 }], reason: 'Charger does not charge' });
    expect(asked.statusCode, asked.body).toBe(201);
    expect(asked.json().status).toBe('requested');
    // Only one open request per order.
    expect((await http.post(`/v1/orders/${id}/replacement`, retailer.token, { items: [{ orderItemId: itemId, qty: 1 }], reason: 'Again please' })).json().code).toBe('REPLACEMENT_OPEN');

    const list = (await http.get('/v1/wholesaler/replacements', shop.token)).json().items;
    expect(list).toHaveLength(1);
    const stockBefore = await stock();
    const approved = await http.post(`/v1/wholesaler/replacements/${list[0].id}/approve`, shop.token, {});
    expect(approved.statusCode, approved.body).toBe(200);
    const newOrder = approved.json().replacementOrder;
    expect(newOrder.status).toBe('accepted');
    expect(await stock()).toBe((stockBefore as number) - 1);

    const fresh = (await http.get(`/v1/orders/${newOrder.id}`, retailer.token)).json();
    expect(fresh.totalPaise).toBe(0);
    expect(fresh.replacementFor.id).toBe(id);
    expect(fresh.items[0].qty).toBe(1);

    // Packed and delivered like any other order; the rider sees it is a replacement.
    await http.post(`/v1/wholesaler/orders/${newOrder.id}/pack`, shop.token);
    await deliver(newOrder.id);
    expect((await http.get(`/v1/delivery/orders/${newOrder.id}`, rider.token)).json().replacementFor.orderNumber).toBe(before.orderNumber);
    const done = (await http.get(`/v1/orders/${id}`, retailer.token)).json();
    expect(done.replacement.status).toBe('completed');
    // 1 of 3 pieces was replaced: 2 can still be asked for, not 3.
    expect((await http.post(`/v1/orders/${id}/replacement`, retailer.token, { items: [{ orderItemId: itemId, qty: 3 }], reason: 'All are bad' })).json().code).toBe('TOO_MANY_PIECES');
  });

  it('needs a reason to reject, and the admin can decide instead of the shop', async () => {
    const { id, itemId } = await delivered();
    const r = (await http.post(`/v1/orders/${id}/replacement`, retailer.token, { items: [{ orderItemId: itemId, qty: 1 }], reason: 'Broken pin' })).json();
    expect((await http.post(`/v1/wholesaler/replacements/${r.id}/reject`, shop.token, {})).statusCode).toBe(400);
    const rejected = await http.post(`/v1/admin/replacements/${r.id}/reject`, admin, { note: 'Damage caused by the user' });
    expect(rejected.json().status).toBe('rejected');
    expect((await http.post(`/v1/wholesaler/replacements/${r.id}/approve`, shop.token, {})).json().code).toBe('REPLACEMENT_DECIDED');
  });

  it('is closed before delivery and after the time limit', async () => {
    const id = await order();
    const early = await http.post(`/v1/orders/${id}/replacement`, retailer.token, { items: [{ orderItemId: '00000000-0000-0000-0000-000000000000', qty: 1 }], reason: 'Too early' });
    expect(early.json().code).toBe('NOT_DELIVERED');

    const d = await delivered();
    await t.db.update(orders).set({ deliveredAt: new Date(Date.now() - 49 * 3_600_000) }).where(eq(orders.id, d.id));
    const late = await http.post(`/v1/orders/${d.id}/replacement`, retailer.token, { items: [{ orderItemId: d.itemId, qty: 1 }], reason: 'Too late now' });
    expect(late.json().code).toBe('REPLACEMENT_CLOSED');
  });

  it('cannot be approved without stock', async () => {
    const { id, itemId } = await delivered();
    const r = (await http.post(`/v1/orders/${id}/replacement`, retailer.token, { items: [{ orderItemId: itemId, qty: 2 }], reason: 'Both dead' })).json();
    await t.db.update(productVariants).set({ stockQty: 1 }).where(eq(productVariants.id, charger));
    expect((await http.post(`/v1/wholesaler/replacements/${r.id}/approve`, shop.token, {})).json().code).toBe('OUT_OF_STOCK');
  });
});
