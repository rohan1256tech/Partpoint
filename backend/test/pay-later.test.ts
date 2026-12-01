import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { orders, supplierOffers } from '../src/db/schema.js';
import { api, catalogProduct, createTestApp, forward, resetDb, signIn, supply, type TestContext } from './helpers.js';

let t: TestContext;
let http: ReturnType<typeof api>;
let admin: string;
let retailer: { id: string; token: string };
let linked: { id: string; token: string };
let other: { id: string; token: string };
let variantId: string;
let addressId: string;
let seq = 0;

const DAY = 86_400_000;
const addCart = (qty: number) => http.put(`/v1/cart/items/${variantId}`, retailer.token, { qty });
const place = (extra: object = { paymentMethod: 'pay_later', payLaterDays: 15 }) =>
  http.post('/v1/orders', retailer.token, { addressId, idempotencyKey: `pay-later-${++seq}`, ...extra });
const link = (wholesalerId: string, creditLimitPaise: number, dueDays = 15) =>
  http.post('/v1/admin/pay-later/accounts', admin, { retailerId: retailer.id, wholesalerId, creditLimitPaise, dueDays });
const account = async (wholesalerId: string) =>
  (await http.get('/v1/admin/pay-later/accounts', admin)).json().items.find((a: { wholesaler: { id: string } }) => a.wholesaler.id === wholesalerId);
const pay = (orderId: string, amountPaise: number, idempotencyKey = `payment-${++seq}`) =>
  http.post(`/v1/admin/pay-later/bills/${orderId}/payments`, admin, { amountPaise, method: 'upi', idempotencyKey });
const deliver = (id: string, daysAgo = 0) =>
  t.db.update(orders).set({ status: 'delivered', deliveredAt: new Date(Date.now() - daysAgo * DAY) }).where(eq(orders.id, id));

async function placeOne(qty = 1): Promise<{ id: string; totalPaise: number }> {
  await addCart(qty);
  const res = await place();
  expect(res.statusCode, res.body).toBe(201);
  return res.json().orders[0];
}

beforeEach(async () => {
  t = await createTestApp();
  await resetDb(t.db);
  http = api(t);
  admin = (await signIn(t, 'admin')).token;
  linked = await signIn(t, 'wholesaler', { name: 'Linked Parts' });
  other = await signIn(t, 'wholesaler', { name: 'Other Parts' });
  retailer = await signIn(t, 'retailer', { name: 'Ravi' });
  const categoryId = (await http.post('/v1/admin/categories', admin, { name: 'Batteries' })).json().id;
  variantId = (
    await catalogProduct(http, admin, { categoryId, name: 'Battery', variants: [{ name: 'Std', mrpPaise: 200_000, pricePaise: 100_000 }] })
  ).variantId;
  await supply(http, linked.token, variantId, 80_000, 50);
  await supply(http, other.token, variantId, 70_000, 50);
  addressId = (
    await http.post('/v1/me/addresses', retailer.token, {
      contactName: 'Ravi',
      contactPhone: '9876543210',
      line1: 'Shop 4',
      city: 'Nashik',
      state: 'Maharashtra',
      pincode: '422001',
    })
  ).json().id;
});

describe('pay later accounts', () => {
  it('only an admin can link, once per pair, and only a retailer to a wholesaler', async () => {
    expect((await link(linked.id, 500_000)).statusCode).toBe(201);
    expect((await link(linked.id, 900_000)).json().code).toBe('ACCOUNT_EXISTS');
    expect((await link(retailer.id, 500_000)).statusCode).toBe(400);
    const body = { retailerId: retailer.id, wholesalerId: other.id, creditLimitPaise: 999_999, dueDays: 30 };
    for (const token of [retailer.token, linked.token]) {
      expect((await http.post('/v1/admin/pay-later/accounts', token, body)).statusCode).toBe(403);
    }
  });
});

describe('ordering with pay later', () => {
  it('keeps normal orders working without an account, and refuses pay later', async () => {
    await addCart(1);
    expect((await place()).json().code).toBe('PAY_LATER_UNAVAILABLE');
    expect((await http.get('/v1/pay-later/quote', retailer.token)).json()).toMatchObject({ allowed: false });
    const normal = await place({});
    expect(normal.statusCode).toBe(201);
    const detail = (await http.get(`/v1/orders/${normal.json().orders[0].id}`, retailer.token)).json();
    expect(detail).toMatchObject({ paymentMethod: 'normal', payLater: null });
  });

  it('uses credit from the moment of ordering, and gives it back on cancelling', async () => {
    await link(linked.id, 500_000);
    const order = await placeOne(2);
    expect((await account(linked.id)).usedPaise).toBe(order.totalPaise);
    expect((await http.get('/v1/pay-later', retailer.token)).json()).toMatchObject({
      enabled: true,
      largestOrderPaise: 500_000 - order.totalPaise,
      totals: { owedPaise: order.totalPaise },
    });
    await t.db.update(orders).set({ status: 'cancelled' }).where(eq(orders.id, order.id));
    expect((await account(linked.id)).usedPaise).toBe(0);
  });

  it('returns the same order when the app retries', async () => {
    await link(linked.id, 500_000);
    await addCart(1);
    const body = { addressId, idempotencyKey: 'same-retry-key', paymentMethod: 'pay_later', payLaterDays: 15 };
    const first = (await http.post('/v1/orders', retailer.token, body)).json();
    const again = (await http.post('/v1/orders', retailer.token, body)).json();
    expect(again.orders[0].id).toBe(first.orders[0].id);
    expect((await account(linked.id)).usedPaise).toBe(first.totalPaise);
    const switched = await http.post('/v1/orders', retailer.token, { addressId, idempotencyKey: 'same-retry-key' });
    expect(switched.json().code).toBe('ORDER_ALREADY_PLACED');
  });

  it('enforces the limit, the stock, an inactive link and the agreed days', async () => {
    await link(linked.id, 250_000);
    await addCart(5);
    expect((await place()).json().code).toBe('PAY_LATER_LIMIT');
    await addCart(1);
    expect((await place({ paymentMethod: 'pay_later' })).statusCode).toBe(400);
    expect((await place({ paymentMethod: 'pay_later', payLaterDays: 30 })).json().code).toBe('PAY_LATER_CHANGED');
    await t.db.update(supplierOffers).set({ stockQty: 0 }).where(eq(supplierOffers.wholesalerId, linked.id));
    expect((await place()).json().code).toBe('PAY_LATER_ITEMS');
    const { id } = await account(linked.id);
    await http.patch(`/v1/admin/pay-later/accounts/${id}`, admin, { isActive: false });
    expect((await place()).json().code).toBe('PAY_LATER_UNAVAILABLE');
    // Nothing was placed, so the cart is still there.
    expect((await http.get('/v1/cart', retailer.token)).json().lines).toHaveLength(1);
  });

  it('never goes over the limit when two orders are placed at once', async () => {
    await link(linked.id, 250_000);
    await addCart(2);
    const results = await Promise.all([place(), place()]);
    expect(results.filter((r) => r.statusCode === 201)).toHaveLength(1);
    const a = await account(linked.id);
    expect(a.usedPaise).toBeLessThanOrEqual(a.creditLimitPaise);
  });

  it('blocks new pay later orders while a bill is overdue, until it is paid', async () => {
    await link(linked.id, 900_000);
    const late = await placeOne();
    await deliver(late.id, 16);
    expect((await account(linked.id)).overduePaise).toBe(late.totalPaise);
    await addCart(1);
    expect((await place()).json().code).toBe('PAY_LATER_OVERDUE');
    expect((await pay(late.id, late.totalPaise)).json()).toMatchObject({ state: 'paid', remainingPaise: 0 });
    expect((await place()).statusCode).toBe(201);
  });
});

describe('sending a pay later order', () => {
  it('goes only to a linked wholesaler, whole, and stock is untouched when refused', async () => {
    await link(linked.id, 500_000);
    const order = await placeOne();
    // The unlinked wholesaler is cheaper, but is not offered.
    const options = (await http.get(`/v1/admin/orders/${order.id}/suppliers`, admin)).json();
    expect(options.wholesalers.map((w: { id: string }) => w.id)).toEqual([linked.id]);
    expect(options.suggestedWholesalerId).toBe(linked.id);
    const refused = await http.post(`/v1/admin/orders/${order.id}/forward`, admin, { wholesalerId: other.id });
    expect(refused.json().code).toBe('PAY_LATER_NOT_LINKED');
    const [offer] = await t.db.select().from(supplierOffers).where(eq(supplierOffers.wholesalerId, other.id));
    expect(offer?.stockQty).toBe(50);
    expect(await forward(http, admin, order.id, linked.id)).toMatchObject({ status: 'forwarded', paymentMethod: 'pay_later' });
  });

  it('cannot be split between two wholesalers, even if both are linked', async () => {
    await link(linked.id, 500_000);
    await link(other.id, 100);
    const categoryId = (await http.post('/v1/admin/categories', admin, { name: 'Cables' })).json().id;
    const second = await catalogProduct(http, admin, { categoryId, name: 'Cable', variants: [{ name: 'Std', mrpPaise: 20_000, pricePaise: 10_000 }] });
    await supply(http, linked.token, second.variantId, 5_000, 10);
    await supply(http, other.token, second.variantId, 5_000, 10);
    await http.put(`/v1/cart/items/${second.variantId}`, retailer.token, { qty: 1 });
    const order = await placeOne();
    const { items } = (await http.get(`/v1/admin/orders/${order.id}`, admin)).json();
    const assignments = [
      { itemId: items[0].id, wholesalerId: linked.id },
      { itemId: items[1].id, wholesalerId: other.id },
    ];
    expect((await http.post(`/v1/admin/orders/${order.id}/forward`, admin, { assignments })).json().code).toBe('PAY_LATER_NO_SPLIT');
  });

  it('moves the credit to the wholesaler it is sent to, if there is enough there', async () => {
    await link(linked.id, 500_000);
    await link(other.id, 100);
    const order = await placeOne();
    const to = () => http.post(`/v1/admin/orders/${order.id}/forward`, admin, { wholesalerId: other.id });
    expect((await to()).json().code).toBe('PAY_LATER_LIMIT');
    await http.patch(`/v1/admin/pay-later/accounts/${(await account(other.id)).id}`, admin, { creditLimitPaise: 300_000 });
    expect((await to()).statusCode).toBe(200);
    expect((await account(linked.id)).usedPaise).toBe(0);
    expect((await account(other.id)).usedPaise).toBe(order.totalPaise);
  });

  it('can become a normal order only while it waits for a wholesaler', async () => {
    await link(linked.id, 500_000);
    const order = await placeOne();
    const change = (id: string) => http.post(`/v1/admin/pay-later/bills/${id}/switch-to-normal`, admin, { reason: 'Retailer agreed' });
    expect((await change(order.id)).statusCode).toBe(200);
    expect((await account(linked.id)).usedPaise).toBe(0);
    await forward(http, admin, order.id, other.id);
    const sent = await placeOne();
    await forward(http, admin, sent.id, linked.id);
    expect((await change(sent.id)).statusCode).toBe(409);
  });
});

describe('payments', () => {
  it('takes part payments after delivery, never more than is owed, and voids mistakes', async () => {
    await link(linked.id, 500_000);
    const order = await placeOne();
    expect((await pay(order.id, 1_000)).json().code).toBe('NOT_DELIVERED');
    await deliver(order.id);
    expect((await pay(order.id, 1_000)).json()).toMatchObject({ state: 'due', paidPaise: 1_000 });
    expect((await pay(order.id, order.totalPaise)).json().code).toBe('OVERPAYMENT');
    for (const amount of [0, -5, 1.5]) expect((await pay(order.id, amount)).statusCode).toBe(400);
    expect((await pay(order.id, order.totalPaise - 1_000)).json().state).toBe('paid');

    const list = () => http.get(`/v1/admin/pay-later/bills/${order.id}/payments`, admin);
    const [first] = (await list()).json().items;
    const voidIt = () => http.post(`/v1/admin/pay-later/payments/${first.id}/void`, admin, { reason: 'Wrong bill' });
    expect((await voidIt()).json()).toMatchObject({ state: 'due', remainingPaise: 1_000 });
    expect((await voidIt()).statusCode).toBe(409);
    expect((await list()).json().items).toHaveLength(2);
  });

  it('records a double click once, and never overpays in parallel', async () => {
    await link(linked.id, 500_000);
    const order = await placeOne();
    await deliver(order.id);
    const twice = await Promise.all([pay(order.id, 1_000, 'double-click-key'), pay(order.id, 1_000, 'double-click-key')]);
    expect(twice.map((r) => r.statusCode)).toEqual([201, 201]);
    const rest = order.totalPaise - 1_000;
    const race = await Promise.all([pay(order.id, rest), pay(order.id, rest)]);
    expect(race.map((r) => r.statusCode).sort()).toEqual([201, 409]);
    expect((await account(linked.id)).usedPaise).toBe(0);
    expect((await pay(order.id, 5, 'double-click-key')).json().code).toBe('IDEMPOTENCY_KEY_REUSED');
  });

  it('counts the due date from delivery and keeps the days agreed at checkout', async () => {
    await link(linked.id, 500_000);
    const order = await placeOne();
    const bill = async () => (await http.get(`/v1/orders/${order.id}`, retailer.token)).json().payLater;
    expect(await bill()).toMatchObject({ state: 'not_due', dueAt: null });
    await http.patch(`/v1/admin/pay-later/accounts/${(await account(linked.id)).id}`, admin, { dueDays: 2 });
    await deliver(order.id, 10);
    const b = await bill();
    expect(b).toMatchObject({ state: 'due', dueDays: 15 });
    expect(Math.round((new Date(b.dueAt).getTime() - Date.now()) / DAY)).toBe(5);
  });
});

describe('who sees what', () => {
  it('hides wholesalers from the retailer, and other bills from a wholesaler', async () => {
    await link(linked.id, 500_000);
    const order = await placeOne();
    await forward(http, admin, order.id, linked.id);
    await deliver(order.id);

    const mine = await http.get('/v1/pay-later', retailer.token);
    expect(mine.json().items).toHaveLength(1);
    expect(mine.body).not.toContain(linked.id);
    expect(mine.body).not.toContain('Linked Parts');

    const theirs = (await http.get('/v1/wholesaler/pay-later', linked.token)).json();
    expect(theirs.totals.owedPaise).toBe(order.totalPaise);
    expect(theirs.items[0]).toMatchObject({ orderId: order.id, state: 'due' });
    expect((await http.get('/v1/wholesaler/pay-later', other.token)).json()).toMatchObject({ items: [], totals: { owedPaise: 0 } });

    expect((await http.get('/v1/admin/pay-later/bills', linked.token)).statusCode).toBe(403);
    const forged = { amountPaise: 1, method: 'cash', idempotencyKey: 'forged-payment' };
    for (const token of [linked.token, retailer.token]) {
      expect((await http.post(`/v1/admin/pay-later/bills/${order.id}/payments`, token, forged)).statusCode).toBe(403);
    }
    const filtered = (await http.get('/v1/admin/orders?paymentMethod=pay_later', admin)).json().items;
    expect(filtered.map((o: { id: string }) => o.id)).toEqual([order.id]);
  });
});
