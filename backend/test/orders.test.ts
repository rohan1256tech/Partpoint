import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { auditLogs, coupons, orders, productVariants, settings } from '../src/db/schema.js';
import { allocate, commissionFor, couponDiscount, orderTotals } from '../src/modules/orders/pricing.js';
import { api, catalogProduct, createTestApp, pack, resetDb, signIn, type TestContext } from './helpers.js';

// ---------------------------------------------------------------- pure money maths

describe('order pricing', () => {
  it('allocates a discount exactly, in whole paise', () => {
    expect(allocate(100, [1, 1, 1])).toEqual([34, 33, 33]);
    expect(allocate(1000, [30_000, 10_000])).toEqual([750, 250]);
    expect(allocate(0, [5, 5])).toEqual([0, 0]);
    for (const [total, weights] of [
      [997, [3, 7, 11, 13]],
      [1, [1, 1]],
      [12_345, [99_999, 1]],
    ] as const) {
      expect(allocate(total, weights).reduce((a, b) => a + b, 0)).toBe(total);
    }
  });

  it('takes the commission on goods, less a coupon', () => {
    expect(commissionFor({ subtotalPaise: 100_000, discountPaise: 0 }, 500)).toBe(5_000);
    expect(commissionFor({ subtotalPaise: 100_000, discountPaise: 2_000 }, 500)).toBe(3_000);
    expect(commissionFor({ subtotalPaise: 333, discountPaise: 0 }, 500)).toBe(17); // whole paise
    expect(orderTotals(5_000, 9_000, 0).discountPaise).toBe(5_000); // never more than the goods
  });

  it('caps coupon discounts', () => {
    expect(couponDiscount({ discountType: 'percent', discountValue: 1000, maxDiscountPaise: 5_000 }, 100_000)).toBe(5_000);
    expect(couponDiscount({ discountType: 'percent', discountValue: 1000, maxDiscountPaise: null }, 100_000)).toBe(10_000);
    expect(couponDiscount({ discountType: 'flat', discountValue: 50_000, maxDiscountPaise: null }, 20_000)).toBe(20_000);
  });
});

// ---------------------------------------------------------------- API

let t: TestContext;
let http: ReturnType<typeof api>;
let admin: string;
let w1: { id: string; token: string };
let w2: { id: string; token: string };
let retailer: { id: string; token: string };
let addressId: string;
/** display: 380 points (10+ at 350), 120 in w1's shop (Nashik). battery: 900 points, at least 2, 5 in w2's shop (Pune). */
let display: string;
let battery: string;

beforeEach(async () => {
  t = await createTestApp();
  await resetDb(t.db);
  http = api(t);
  admin = (await signIn(t, 'admin')).token;
  const categoryId = (await http.post('/v1/admin/categories', admin, { name: 'Displays' })).json().id;
  w1 = await signIn(t, 'wholesaler', { name: 'Lamington Mobile Hub', city: 'Nashik' });
  w2 = await signIn(t, 'wholesaler', { name: 'Karol Bagh Parts', city: 'Pune' });
  retailer = await signIn(t, 'retailer');

  display = (
    await catalogProduct(http, admin, {
      wholesalerId: w1.id,
      categoryId,
      name: 'Display for Galaxy A15',
      hsnCode: '85177900',
      variants: [{ name: 'Black', mrpPaise: 45_000, pricePaise: 38_000, stockQty: 120, slabs: [{ minQty: 10, pricePaise: 35_000 }] }],
    })
  ).variantId;
  battery = (
    await catalogProduct(http, admin, {
      wholesalerId: w2.id,
      categoryId,
      name: 'Battery for Redmi Note 12',
      variants: [{ name: '5000 mAh', mrpPaise: 120_000, pricePaise: 90_000, stockQty: 5, minOrderQty: 2 }],
    })
  ).variantId;

  addressId = (
    await http.post('/v1/me/addresses', retailer.token, {
      contactName: 'Ravi',
      contactPhone: '9876543210',
      line1: 'Shop 4, Gandhi Market',
      city: 'Nashik',
      state: 'Maharashtra',
      pincode: '422001',
    })
  ).json().id;
});
afterEach(async () => {
  await t.close();
});

const stockOf = async (variantId: string) =>
  (await t.db.select({ s: productVariants.stockQty }).from(productVariants).where(eq(productVariants.id, variantId)))[0]?.s;

const place = (token = retailer.token, extra: Record<string, unknown> = {}) =>
  http.post('/v1/orders', token, { addressId, idempotencyKey: `key-${Math.random()}`, ...extra });

async function orderOf(variant: string, qty: number): Promise<string> {
  await http.put(`/v1/cart/items/${variant}`, retailer.token, { qty });
  const res = await place();
  expect(res.statusCode, res.body).toBe(201);
  return res.json().orders[0].id as string;
}

describe('addresses', () => {
  it('makes the first address the default and keeps exactly one default', async () => {
    const list = async () => (await http.get('/v1/me/addresses', retailer.token)).json().items;
    expect((await list())[0]).toMatchObject({ id: addressId, isDefault: true, contactPhone: '+919876543210' });

    const second = (
      await http.post('/v1/me/addresses', retailer.token, {
        label: 'Godown',
        contactName: 'Ravi',
        contactPhone: '9876543210',
        line1: 'Plot 9',
        city: 'Nashik',
        state: 'Maharashtra',
        pincode: '422002',
        isDefault: true,
      })
    ).json();
    expect((await list()).filter((a: { isDefault: boolean }) => a.isDefault).map((a: { id: string }) => a.id)).toEqual([second.id]);

    await http.del(`/v1/me/addresses/${second.id}`, retailer.token);
    expect((await list())[0]).toMatchObject({ id: addressId, isDefault: true });
  });

  it('forgets the map point when the address itself changes', async () => {
    const path = `/v1/me/addresses/${addressId}`;
    await http.patch(path, retailer.token, { latitude: 19.9975, longitude: 73.7898 });
    expect((await http.patch(path, retailer.token, { contactName: 'Ravi K' })).json()).toMatchObject({ latitude: 19.9975, longitude: 73.7898 });
    expect((await http.patch(path, retailer.token, { line1: 'Shop 9, New Road' })).json()).toMatchObject({ latitude: null, longitude: null });
    expect((await http.patch(path, retailer.token, { line1: 'Shop 10', latitude: 18.5, longitude: 73.8 })).json()).toMatchObject({ latitude: 18.5, longitude: 73.8 });
  });

  it('keeps addresses private to their owner', async () => {
    const other = await signIn(t, 'retailer');
    expect((await http.patch(`/v1/me/addresses/${addressId}`, other.token, { city: 'X' })).statusCode).toBe(404);
    expect((await http.del(`/v1/me/addresses/${addressId}`, other.token)).statusCode).toBe(404);
    expect((await http.get('/v1/me/addresses', other.token)).json().items).toEqual([]);
  });
});

describe('wishlist', () => {
  it('adds, lists and removes; hidden products drop out', async () => {
    const productId = (await http.get(`/v1/products?q=galaxy`, retailer.token)).json().items[0].id;
    expect((await http.put(`/v1/wishlist/${productId}`, retailer.token)).statusCode).toBe(204);
    expect((await http.put(`/v1/wishlist/${productId}`, retailer.token)).statusCode).toBe(204); // idempotent
    expect((await http.get('/v1/wishlist', retailer.token)).json().items.map((p: { id: string }) => p.id)).toEqual([productId]);

    await http.post(`/v1/admin/products/${productId}/hide`, admin, {});
    expect((await http.get('/v1/wishlist', retailer.token)).json().items).toEqual([]);
    expect((await http.put(`/v1/wishlist/${productId}`, retailer.token)).statusCode).toBe(404);

    expect((await http.del(`/v1/wishlist/${productId}`, retailer.token)).statusCode).toBe(204);
  });
});

describe('shops and cart', () => {
  it('lists shops with something to sell, nearest first, and searches shops and products', async () => {
    await signIn(t, 'wholesaler', { name: 'Empty Shop' }); // nothing for sale: not listed
    const names = async (q = '') => (await http.get(`/v1/shops${q}`, retailer.token)).json().items.map((s: { name: string }) => s.name);
    expect(await names()).toEqual(['Karol Bagh Parts', 'Lamington Mobile Hub']); // no locations yet: by name
    expect(await names('?q=lamington')).toEqual(['Lamington Mobile Hub']);
    expect(await names('?q=redmi')).toEqual(['Karol Bagh Parts']); // sells it

    // Shop and retailer both confirm where they are: the near one comes first.
    await http.patch(`/v1/me/addresses/${addressId}`, retailer.token, { latitude: 19.9975, longitude: 73.7898 }); // Nashik
    expect((await http.put('/v1/me/shop-location', w1.token, { latitude: 20.0, longitude: 73.79 })).json().profile).toMatchObject({ latitude: 20.0 });
    await http.put('/v1/me/shop-location', w2.token, { latitude: 18.5204, longitude: 73.8567 }); // Pune
    const shops = (await http.get('/v1/shops', retailer.token)).json().items;
    expect(shops.map((s: { name: string }) => s.name)).toEqual(['Lamington Mobile Hub', 'Karol Bagh Parts']);
    expect(shops[0]).toMatchObject({ id: w1.id, productCount: 1, distanceKm: 0.3, paired: false });
    expect(shops[1].distanceKm).toBeGreaterThan(150);

    expect((await http.put('/v1/me/shop-location', w1.token, { latitude: 95, longitude: 0 })).statusCode).toBe(400);
    expect((await http.put('/v1/me/shop-location', retailer.token, { latitude: 1, longitude: 1 })).statusCode).toBe(403);
    expect((await http.get('/v1/shops', w1.token)).statusCode).toBe(403); // shops do not see each other
  });

  it('shows one shop’s products, and closes the shop of a blocked wholesaler', async () => {
    const inShop = async () => (await http.get(`/v1/products?shopId=${w1.id}`, retailer.token)).json().items;
    expect((await inShop()).map((p: { name: string }) => p.name)).toEqual(['Display for Galaxy A15']);
    expect((await inShop())[0].shop).toEqual({ id: w1.id, name: 'Lamington Mobile Hub', city: 'Nashik' });
    await http.put(`/v1/cart/items/${display}`, retailer.token, { qty: 2 });

    await http.post(`/v1/admin/users/${w1.id}/block`, admin, { reason: 'KYC expired' });
    expect(await inShop()).toEqual([]);
    expect((await http.get(`/v1/shops/${w1.id}`, retailer.token)).statusCode).toBe(404);
    expect((await http.get('/v1/cart', retailer.token)).json().lines[0].issue).toBe('UNAVAILABLE');
    expect((await place()).json().code).toBe('CART_NEEDS_ATTENTION');
  });

  it('groups the cart by shop, and applies the smallest order to each shop', async () => {
    await http.put(`/v1/cart/items/${display}`, retailer.token, { qty: 1 }); // 380: below 500
    await http.put(`/v1/cart/items/${battery}`, retailer.token, { qty: 2 }); // 1,800
    const cart = (await http.get('/v1/cart', retailer.token)).json();
    expect(cart.shops).toMatchObject([
      { id: w1.id, name: 'Lamington Mobile Hub', subtotalPaise: 38_000, belowMinOrder: true, canCheckout: false },
      { id: w2.id, name: 'Karol Bagh Parts', subtotalPaise: 180_000, belowMinOrder: false, canCheckout: true },
    ]);
    expect(cart).toMatchObject({ subtotalPaise: 218_000, canCheckout: false, itemCount: 2 });
    const one = (await http.get(`/v1/cart?shopId=${w2.id}`, retailer.token)).json();
    expect(one).toMatchObject({ subtotalPaise: 180_000, canCheckout: true, itemCount: 1 });

    expect((await place()).json().code).toBe('CHOOSE_SHOP');
    expect((await place(retailer.token, { shopId: w1.id })).statusCode).toBe(409);
    expect((await place(retailer.token, { shopId: w2.id })).statusCode).toBe(201);
    // Only that shop's items left the cart.
    expect((await http.get('/v1/cart', retailer.token)).json().lines.map((l: { variantId: string }) => l.variantId)).toEqual([display]);
  });

  it('prices lines with bulk slabs, and enforces the minimum quantity and stock', async () => {
    const cart = (await http.put(`/v1/cart/items/${display}`, retailer.token, { qty: 10 })).json();
    expect(cart.lines[0]).toMatchObject({ qty: 10, unitPricePaise: 35_000, lineTotalPaise: 350_000, stockQty: 120, issue: null });
    expect((await http.put(`/v1/cart/items/${battery}`, retailer.token, { qty: 1 })).json().code).toBe('BELOW_MIN_QTY');
    expect((await http.put(`/v1/cart/items/${battery}`, retailer.token, { qty: 6 })).json().code).toBe('OUT_OF_STOCK');
  });

  it('flags lines that became unavailable and blocks checkout', async () => {
    await http.put(`/v1/cart/items/${display}`, retailer.token, { qty: 2 });
    await t.db.update(productVariants).set({ isActive: false }).where(eq(productVariants.id, display));
    const cart = (await http.get('/v1/cart', retailer.token)).json();
    expect(cart.lines[0].issue).toBe('UNAVAILABLE');
    expect(cart.canCheckout).toBe(false);
    expect((await place()).json().code).toBe('CART_NEEDS_ATTENTION');
  });

  it('is only for retailers', async () => {
    expect((await http.get('/v1/cart', w1.token)).statusCode).toBe(403);
  });
});

describe('placing orders', () => {
  it('goes straight to the shop: it is told, sees the retailer, and its stock is taken', async () => {
    await http.put('/v1/me/push-token', w1.token, { token: 'wholesaler-device-token-0001' });
    const id = await orderOf(display, 10);
    await t.pushes();
    expect(t.push.titlesFor('wholesaler-device-token-0001')).toEqual(['New order']);
    expect(await stockOf(display)).toBe(110);
    expect((await http.get('/v1/cart', retailer.token)).json().itemCount).toBe(0);

    const mine = (await http.get(`/v1/orders/${id}`, retailer.token)).json();
    expect(mine).toMatchObject({
      orderNumber: expect.stringMatching(/^RZ-\d{8}-\d{6}$/),
      status: 'placed',
      totalPaise: 350_000,
      wholesaler: { id: w1.id, businessName: 'Lamington Mobile Hub' },
      commissionPaise: null, // between the shop and the platform
      riderPayPaise: null,
      collectPaise: null,
      pickup: { addressLine: '1 Market Road' }, // the shop's contact, to settle directly
    });
    const theirs = (await http.get(`/v1/wholesaler/orders/${id}`, w1.token)).json();
    expect(theirs).toMatchObject({ totalPaise: 350_000, commissionPaise: 17_500, address: { line1: 'Shop 4, Gandhi Market', contactPhone: '+919876543210' } });
    expect((await http.get('/v1/admin/orders?status=placed', admin)).json().items).toMatchObject([{ id, wholesaler: { id: w1.id }, attention: null }]);
  });

  it('returns the same order for a retried request, taking stock once', async () => {
    await http.put(`/v1/cart/items/${display}`, retailer.token, { qty: 3 });
    const body = { addressId, idempotencyKey: 'retry-key-0001' };
    const [a, b] = await Promise.all([http.post('/v1/orders', retailer.token, body), http.post('/v1/orders', retailer.token, body)]);
    const ok = [a, b].filter((r) => r.statusCode === 201);
    expect(ok.length).toBeGreaterThanOrEqual(1);
    expect((await http.post('/v1/orders', retailer.token, body)).json().checkoutId).toBe(ok[0]?.json().checkoutId);
    expect((await http.get('/v1/orders', retailer.token)).json().items).toHaveLength(1);
    expect(await stockOf(display)).toBe(117);
  });

  it('never sells the same pieces twice when two retailers order at once', async () => {
    const other = await signIn(t, 'retailer');
    const theirAddress = (
      await http.post('/v1/me/addresses', other.token, {
        contactName: 'Asha', contactPhone: '9876500000', line1: 'Shop 9', city: 'Nashik', state: 'Maharashtra', pincode: '422001',
      })
    ).json().id;
    await http.put(`/v1/cart/items/${battery}`, retailer.token, { qty: 3 });
    await http.put(`/v1/cart/items/${battery}`, other.token, { qty: 3 });
    const results = await Promise.all([place(), place(other.token, { addressId: theirAddress })]);
    expect(results.map((r) => r.statusCode).sort()).toEqual([201, 409]);
    expect(await stockOf(battery)).toBe(2);
  });

  it('rejects an empty cart and someone else’s address', async () => {
    expect((await place()).json().code).toBe('CART_EMPTY');
    const other = await signIn(t, 'retailer');
    await http.put(`/v1/cart/items/${display}`, other.token, { qty: 2 });
    expect((await http.post('/v1/orders', other.token, { addressId, idempotencyKey: 'steal-address' })).statusCode).toBe(404);
  });
});

describe('coupons and settings', () => {
  beforeEach(async () => {
    await t.db.insert(coupons).values({
      code: 'WELCOME10',
      discountType: 'percent',
      discountValue: 1000,
      maxDiscountPaise: 50_000,
      minOrderPaise: 100_000,
      perUserLimit: 1,
    });
  });

  it('applies a coupon once per retailer, at the platform’s cost', async () => {
    await http.put(`/v1/cart/items/${display}`, retailer.token, { qty: 20 }); // 7,000
    const preview = (await http.get('/v1/cart?couponCode=welcome10', retailer.token)).json();
    expect(preview.coupon).toEqual({ code: 'WELCOME10', discountPaise: 50_000 }); // 10% capped at 500
    const placed = (await place(retailer.token, { couponCode: 'welcome10' })).json();
    expect(placed).toMatchObject({ discountPaise: 50_000, totalPaise: 650_000 });
    // 5% of 7,000 less the 500 coupon: we owe the shop 150 on this order.
    expect((await http.get(`/v1/admin/orders/${placed.orders[0].id}`, admin)).json().commissionPaise).toBe(35_000 - 50_000);

    await http.put(`/v1/cart/items/${display}`, retailer.token, { qty: 10 });
    expect((await place(retailer.token, { couponCode: 'WELCOME10' })).json()).toMatchObject({
      code: 'COUPON_INVALID',
      error: 'You have already used this coupon',
    });
  });

  it('explains why a coupon does not apply', async () => {
    await http.put(`/v1/cart/items/${display}`, retailer.token, { qty: 1 });
    expect((await http.get('/v1/cart?couponCode=WELCOME10', retailer.token)).json().couponError).toMatch(/Add 620 points more/);
    await http.put(`/v1/cart/items/${battery}`, retailer.token, { qty: 2 });
    expect((await http.get('/v1/cart?couponCode=WELCOME10', retailer.token)).json()).toMatchObject({ coupon: null, couponError: expect.stringMatching(/one shop/) });
  });

  it('adds the delivery fee to each shop’s order', async () => {
    await http.patch('/v1/admin/settings', admin, { deliveryFeePaise: 4_000 });
    await http.put(`/v1/cart/items/${display}`, retailer.token, { qty: 2 });
    await http.put(`/v1/cart/items/${battery}`, retailer.token, { qty: 2 });
    expect((await http.get('/v1/cart', retailer.token)).json()).toMatchObject({ deliveryFeePaise: 8_000, totalPaise: 76_000 + 180_000 + 8_000 });
    expect((await place(retailer.token, { shopId: w1.id })).json()).toMatchObject({ deliveryFeePaise: 4_000, totalPaise: 80_000 });
    expect((await http.patch('/v1/admin/settings', admin, { deliveryFeePaise: -1 })).statusCode).toBe(400);
    expect((await http.patch('/v1/admin/settings', retailer.token, { deliveryFeePaise: 0 })).statusCode).toBe(403);
  });
});

describe('order lifecycle and access', () => {
  it('lets the shop accept and then pack, in that order', async () => {
    const id = await orderOf(display, 2);
    expect((await http.post(`/v1/wholesaler/orders/${id}/pack`, w1.token)).statusCode).toBe(409);
    expect((await http.post(`/v1/wholesaler/orders/${id}/accept`, w1.token)).json().status).toBe('accepted');
    const packed = (await http.post(`/v1/wholesaler/orders/${id}/pack`, w1.token)).json();
    expect(packed.packedAt).toEqual(expect.any(String));
    for (const [url, token] of [[`/v1/wholesaler/orders/${id}`, w1.token], [`/v1/orders/${id}`, retailer.token]] as const) {
      const { timeline } = (await http.get(url, token)).json();
      expect(timeline.map((e: { status: string }) => e.status)).toEqual(['placed', 'accepted', 'packed']);
    }
    // Too late for either side to back out by themselves.
    expect((await http.post(`/v1/orders/${id}/cancel`, retailer.token)).statusCode).toBe(409);
    expect((await http.post(`/v1/wholesaler/orders/${id}/reject`, w1.token, { reason: 'Late' })).statusCode).toBe(409);
  });

  it('lets the shop reject with a reason: stock returns and the retailer is told', async () => {
    await http.put('/v1/me/push-token', retailer.token, { token: 'retailer-device-token-000001' });
    const id = await orderOf(display, 3);
    await http.post(`/v1/wholesaler/orders/${id}/accept`, w1.token); // can still turn out to be damaged
    expect((await http.post(`/v1/wholesaler/orders/${id}/reject`, w1.token, {})).statusCode).toBe(400); // reason required
    expect((await http.post(`/v1/wholesaler/orders/${id}/reject`, w2.token, { reason: 'x' })).statusCode).toBe(404);
    const res = await http.post(`/v1/wholesaler/orders/${id}/reject`, w1.token, { reason: 'Damaged in godown' });
    expect(res.json()).toMatchObject({ status: 'cancelled', cancelledBy: 'wholesaler' });
    expect(await stockOf(display)).toBe(120);
    expect((await http.post(`/v1/wholesaler/orders/${id}/reject`, w1.token, { reason: 'again' })).statusCode).toBe(409);
    expect(await stockOf(display)).toBe(120); // returned once

    expect((await http.get(`/v1/orders/${id}`, retailer.token)).json()).toMatchObject({ cancelledBy: 'wholesaler', cancelReason: 'Damaged in godown' });
    await t.pushes();
    expect(t.push.titlesFor('retailer-device-token-000001')).toEqual(['Order accepted', 'Order not accepted']);
    const [log] = await t.db.select().from(auditLogs).where(and(eq(auditLogs.action, 'order.reject'), eq(auditLogs.entityId, id)));
    expect(log).toMatchObject({ actorId: w1.id, data: { from: 'accepted', note: 'Damaged in godown' } });
  });

  it('returns stock when the retailer cancels before the shop accepts', async () => {
    const id = await orderOf(display, 4);
    expect(await stockOf(display)).toBe(116);
    expect((await http.post(`/v1/orders/${id}/cancel`, retailer.token)).json()).toMatchObject({ status: 'cancelled', cancelledBy: 'retailer' });
    expect(await stockOf(display)).toBe(120);
  });

  it('shows each party only its own orders, and searches them', async () => {
    const id = await orderOf(display, 2);
    const stranger = await signIn(t, 'retailer');
    expect((await http.get(`/v1/orders/${id}`, stranger.token)).statusCode).toBe(404);
    expect((await http.get(`/v1/wholesaler/orders/${id}`, w2.token)).statusCode).toBe(404);
    expect((await http.post(`/v1/wholesaler/orders/${id}/accept`, w2.token)).statusCode).toBe(404);
    const found = async (url: string, token: string) => (await http.get(url, token)).json().items.length;
    expect(await found('/v1/wholesaler/orders?q=galaxy', w1.token)).toBe(1);
    expect(await found('/v1/wholesaler/orders?q=galaxy', w2.token)).toBe(0);
    expect(await found('/v1/orders?q=lamington', retailer.token)).toBe(1);
    expect(await found('/v1/orders?q=nothing', retailer.token)).toBe(0);
    expect(await found(`/v1/admin/orders?wholesalerId=${w1.id}`, admin)).toBe(1);
    expect(await found('/v1/admin/orders?scope=open', admin)).toBe(1);
  });

  it('lets the admin cancel with an audit record', async () => {
    const id = await orderOf(display, 2);
    const res = await http.post(`/v1/admin/orders/${id}/cancel`, admin, { reason: 'Duplicate order' });
    expect(res.json()).toMatchObject({ status: 'cancelled', cancelledBy: 'admin', cancelReason: 'Duplicate order' });
    const [log] = await t.db.select().from(auditLogs).where(eq(auditLogs.action, 'order.cancelByAdmin'));
    expect(log?.entityId).toBe(id);
    expect(await stockOf(display)).toBe(120);
  });

  it('tells the admin about an order the shop does not answer', async () => {
    const id = await orderOf(display, 2);
    expect((await http.get('/v1/admin/attention', admin)).json().orders).toEqual([]);
    await t.db.update(orders).set({ createdAt: new Date(Date.now() - 16 * 60_000) }).where(eq(orders.id, id));
    expect((await http.get('/v1/admin/attention', admin)).json().orders).toMatchObject([
      { id, kind: 'shop_waiting', wholesaler: 'Lamington Mobile Hub' },
    ]);
    expect((await http.get('/v1/admin/attention', w1.token)).statusCode).toBe(403);
  });
});

describe('settling', () => {
  const pair = (extra: object = {}) =>
    http.post('/v1/admin/pay-later/accounts', admin, { retailerId: retailer.id, wholesalerId: w1.id, ...extra });

  it('offers settling on delivery only to a paired retailer', async () => {
    await http.put(`/v1/cart/items/${display}`, retailer.token, { qty: 2 });
    expect((await place(retailer.token, { paymentMethod: 'on_delivery' })).json().code).toBe('ON_DELIVERY_UNAVAILABLE');
    expect((await pair()).json()).toMatchObject({ onDelivery: true, creditLimitPaise: 0 });
    expect((await http.get('/v1/cart', retailer.token)).json().shops[0].onDelivery).toBe(true);
    expect((await http.get('/v1/shops', retailer.token)).json().items.find((s: { id: string }) => s.id === w1.id).paired).toBe(true);
    // Paired for delivery only: no settling later.
    expect((await place(retailer.token, { paymentMethod: 'pay_later', payLaterDays: 15 })).json().code).toBe('PAY_LATER_UNAVAILABLE');
    expect((await place(retailer.token, { paymentMethod: 'on_delivery' })).statusCode).toBe(201);
  });

  it('follows the amount from the retailer to the rider to the shop', async () => {
    await pair();
    const rider = await signIn(t, 'delivery', { name: 'Raju' });
    await http.put(`/v1/cart/items/${display}`, retailer.token, { qty: 2 });
    const id = (await place(retailer.token, { paymentMethod: 'on_delivery' })).json().orders[0].id;
    await pack(http, w1.token, id);
    expect((await http.get('/v1/delivery/jobs', rider.token)).json().items[0].collectPaise).toBe(76_000);
    await http.post(`/v1/delivery/jobs/${id}/take`, rider.token);
    await http.post(`/v1/delivery/orders/${id}/pickup`, rider.token);
    const otp = (await http.get(`/v1/orders/${id}`, retailer.token)).json().deliveryOtp;

    // The rider must have it before the order can be closed.
    const early = await http.post(`/v1/delivery/orders/${id}/deliver`, rider.token, { otp });
    expect(early.json()).toMatchObject({ code: 'COLLECT_FIRST', error: 'Collect 760 points from the retailer, then confirm it' });
    expect((await http.post(`/v1/wholesaler/orders/${id}/settled`, w1.token)).json().code).toBe('NOT_COLLECTED');
    expect((await http.post(`/v1/delivery/orders/${id}/deliver`, rider.token, { otp, collected: true })).json().status).toBe('delivered');

    expect((await http.get('/v1/delivery/collections', rider.token)).json()).toMatchObject({
      totalPaise: 76_000,
      items: [{ orderId: id, amountPaise: 76_000, shop: { name: 'Lamington Mobile Hub' } }],
    });
    expect((await http.get('/v1/admin/finance/collections', admin)).json().items).toMatchObject([
      { partnerId: rider.id, name: 'Raju', amountPaise: 76_000, orders: 1, shop: { id: w1.id } },
    ]);
    expect((await http.get('/v1/wholesaler/finance', w1.token)).json().toReceive).toMatchObject([{ orderId: id, rider: 'Raju', amountPaise: 76_000 }]);
    expect((await http.post('/v1/me/delete-account', rider.token, { confirm: true })).json().code).toBe('HAS_BALANCE');

    expect((await http.post(`/v1/wholesaler/orders/${id}/settled`, w2.token)).statusCode).toBe(404);
    expect((await http.post(`/v1/wholesaler/orders/${id}/settled`, w1.token)).json().settledAt).toEqual(expect.any(String));
    expect((await http.post(`/v1/wholesaler/orders/${id}/settled`, w1.token)).statusCode).toBe(200); // a second tap is harmless
    expect((await http.get('/v1/delivery/collections', rider.token)).json()).toEqual({ totalPaise: 0, items: [] });
    expect((await http.get('/v1/admin/finance/collections', admin)).json().items).toEqual([]);
  });

  it('lets the shop confirm an order settled directly', async () => {
    const id = await orderOf(display, 2);
    expect((await http.post(`/v1/wholesaler/orders/${id}/settled`, w1.token)).statusCode).toBe(409); // not accepted yet
    await http.post(`/v1/wholesaler/orders/${id}/accept`, w1.token);
    expect((await http.post(`/v1/wholesaler/orders/${id}/settled`, w1.token)).statusCode).toBe(200);
    expect((await http.get(`/v1/orders/${id}`, retailer.token)).json().settledAt).toEqual(expect.any(String));
  });
});

describe('minimum order', () => {
  it('is 500 points of goods by default, and the admin can change it', async () => {
    expect((await http.get('/v1/admin/settings', admin)).json().minOrderPaise).toBe(50_000);
    expect((await http.patch('/v1/admin/settings', admin, { minOrderPaise: -1 })).statusCode).toBe(400);
    expect((await http.patch('/v1/admin/settings', admin, { minOrderPaise: 0 })).json().minOrderPaise).toBe(0);
    expect((await http.patch('/v1/admin/settings', admin, { minOrderPaise: 80_000 })).json().minOrderPaise).toBe(80_000);
  });

  it('ignores one bad saved value without losing the other settings', async () => {
    await http.patch('/v1/admin/settings', admin, { deliveryEarningPaise: 3_000 });
    await t.db.insert(settings).values({ key: 'minOrderPaise', value: -5 }).onConflictDoUpdate({ target: settings.key, set: { value: -5 } });
    const fresh = await createTestApp();
    try {
      expect((await api(fresh).get('/v1/admin/settings', admin)).json()).toMatchObject({ minOrderPaise: 50_000, deliveryEarningPaise: 3_000 });
    } finally {
      await fresh.close();
    }
  });
});
