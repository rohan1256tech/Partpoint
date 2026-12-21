/**
 * The whole business, start to finish, as it runs live: password sign-up and admin approval for
 * everyone, then one normal and one Pay Later order through every step and the things that go
 * wrong on the way. Every step uses the real API; nothing is set directly in the database.
 */
import { afterEach, beforeEach, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { createTestApp, FakeMessaging, resetDb, signIn, testEnv, type TestContext } from './helpers.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;
type Method = 'GET' | 'POST' | 'PUT' | 'PATCH';

const PASSWORD = 'journey-pass-1';
let t: TestContext;
let app: Awaited<ReturnType<typeof buildApp>>;
let messaging: FakeMessaging;
let admin: string;

async function call(method: Method, url: string, token: string | undefined, want: number, payload?: object): Promise<Json> {
  const res = await app.inject({ method, url, ...(token ? { headers: { authorization: `Bearer ${token}` } } : {}), ...(payload ? { payload } : {}) });
  expect(res.statusCode, `${method} ${url}: ${res.body.slice(0, 300)}`).toBe(want);
  return res.headers['content-type']?.includes('json') ? res.json() : res.body;
}
const get = (url: string, token: string, want = 200) => call('GET', url, token, want);
const post = (url: string, token: string, payload: object = {}, want = 200) => call('POST', url, token, want, payload);

/** Signs up in the app, is shut out, and gets in once the admin approves. */
async function join(app_: 'partpoint' | 'delivery', username: string, phone: string, profile: object) {
  const body = { phone, username, password: PASSWORD, name: username, consent: true, profile, app: app_, deviceId: `${username}-phone` };
  const { user, tokens } = await call('POST', '/v1/auth/register/password', undefined, 201, body);
  const blocked = await get(app_ === 'delivery' ? '/v1/delivery/jobs' : '/v1/products', tokens.accessToken, 403);
  expect(blocked.code).toBe('ACCOUNT_PENDING');
  await post(`/v1/admin/users/${user.id}/approve`, admin);
  return { id: user.id as string, token: tokens.accessToken as string };
}

beforeEach(async () => {
  t = await createTestApp();
  await resetDb(t.db);
  admin = (await signIn(t, 'admin')).token;
  messaging = new FakeMessaging();
  app = await buildApp({ env: testEnv({ ALLOW_CODE_LOGIN: 'false' }), db: t.db, messaging, checks: { postgres: async () => {} } });
});

afterEach(async () => {
  await app.close();
});

it('runs the whole business from sign-up to the last payment', { timeout: 60_000 }, async () => {
  // ------------------------------------------------------------ people
  const shop = await join('partpoint', 'ravi.shop', '9812345601', { role: 'retailer', shopName: 'Ravi Mobiles' });
  const stores = { addressLine: '7 Lamington Road', city: 'Mumbai', state: 'Maharashtra', pincode: '400007' };
  const near = await join('partpoint', 'near.store', '9812345602', { role: 'wholesaler', businessName: 'Near Store', ...stores });
  const far = await join('partpoint', 'far.store', '9812345603', { role: 'wholesaler', businessName: 'Far Store', ...stores });
  const rider = await join('delivery', 'raju.rider', '9812345604', { role: 'delivery', vehicleType: 'Bike', vehicleNumber: 'mh 01 ab 1234' });
  const rider2 = await join('delivery', 'sunil.rider', '9812345605', { role: 'delivery', vehicleType: 'Bike', vehicleNumber: '22BH1234AA' });

  // Both start at zero, so riders earn nothing until the admin sets this.
  await call('PATCH', '/v1/admin/settings', admin, 200, { deliveryFeePaise: 4_000, deliveryEarningPaise: 3_000 });

  // ------------------------------------------------------------ the shop adds a product, the admin publishes it
  const category = await post('/v1/admin/categories', admin, { name: 'Batteries' }, 201);
  const draft = {
    categoryId: category.id,
    name: 'Aero battery',
    hsnCode: '85076000',
    gstRateBps: 1800,
    variants: [{ name: 'Std', mrpPaise: 200_000, pricePaise: 100_000, stockQty: 10 }],
  };
  await post('/v1/wholesaler/products', shop.token, draft, 403);
  const product = await post('/v1/wholesaler/products', near.token, draft, 201);
  const variantId = product.variants[0].id as string;
  expect((await get('/v1/shops', shop.token)).items).toHaveLength(0);
  expect((await get('/v1/admin/attention', admin)).pendingProducts).toBe(1);
  await call('PATCH', `/v1/admin/products/${product.id}`, admin, 200, { description: 'Checked by us' });
  await post(`/v1/admin/products/${product.id}/publish`, admin);
  expect((await get('/v1/shops', shop.token)).items).toMatchObject([{ id: near.id, name: 'Near Store', productCount: 1 }]);
  const stock = async () => (await get(`/v1/products/${product.id}`, shop.token)).variants[0].stockQty as number;
  expect(await stock()).toBe(10);

  // More stock waits for the admin.
  await call('PATCH', `/v1/wholesaler/products/variants/${variantId}`, near.token, 200, { stockQty: 20 });
  expect(await stock()).toBe(10);
  const { items: changes } = await get('/v1/admin/stock-changes', admin);
  await post(`/v1/admin/stock-changes/${changes[0].id}/approve`, admin);
  expect(await stock()).toBe(20);

  const address = await post(
    '/v1/me/addresses',
    shop.token,
    { contactName: 'Ravi', contactPhone: '9812345601', line1: 'Shop 4', city: 'Mumbai', state: 'Maharashtra', pincode: '400050' },
    201,
  );
  const addToCart = (qty: number) => call('PUT', `/v1/cart/items/${variantId}`, shop.token, 200, { qty });
  const order = async (key: string, extra: object = {}) =>
    (await post('/v1/orders', shop.token, { addressId: address.id, idempotencyKey: key, ...extra }, 201)).orders[0] as { id: string; totalPaise: number };
  const asShop = (id: string) => get(`/v1/orders/${id}`, shop.token);

  /** Wholesaler accepts and packs; a rider delivers, with the mistakes that happen on the way. */
  async function fulfil(id: string, store: { token: string }) {
    await post(`/v1/wholesaler/orders/${id}/pack`, store.token, {}, 409); // not accepted yet
    await post(`/v1/wholesaler/orders/${id}/accept`, store.token);
    await post(`/v1/wholesaler/orders/${id}/pack`, store.token);
    const invoice = await app.inject({ method: 'GET', url: `/v1/wholesaler/orders/${id}/invoice.pdf`, headers: { authorization: `Bearer ${store.token}` } });
    expect(invoice.statusCode).toBe(200);
    expect(invoice.rawPayload.subarray(0, 4).toString()).toBe('%PDF');

    // Two riders tap together: exactly one gets the job.
    for (const r of [rider, rider2]) await call('PATCH', '/v1/delivery/availability', r.token, 200, { isAvailable: true });
    const taps = await Promise.all(
      [rider, rider2].map((r) =>
        app.inject({ method: 'POST', url: `/v1/delivery/jobs/${id}/take`, headers: { authorization: `Bearer ${r.token}` } }),
      ),
    );
    expect(taps.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    const [winner, loser] = taps[0]?.statusCode === 200 ? [rider, rider2] : [rider2, rider];
    const step = (who: { token: string }, action: string, want = 200, body: object = {}) => post(`/v1/delivery/orders/${id}/${action}`, who.token, body, want);

    // The winner gives it back; the other rider takes it.
    await step(winner, 'decline', 204, { reason: 'Puncture' });
    await post(`/v1/delivery/jobs/${id}/take`, loser.token);
    await get(`/v1/delivery/orders/${id}`, winner.token, 404);

    expect((await asShop(id)).deliveryOtp).toBeNull();
    await step(loser, 'deliver', 409, { otp: '1234' });
    await step(loser, 'pickup');
    await step(loser, 'decline', 409); // too late: the rider has the goods
    await step(loser, 'arriving', 409);
    await step(loser, 'out-for-delivery');
    await step(loser, 'arriving');
    const seen = await asShop(id);
    expect(seen).toMatchObject({ status: 'out_for_delivery', arriving: true, wholesaler: { businessName: 'Near Store' } });
    expect((await get(`/v1/delivery/orders/${id}`, loser.token)).deliveryOtp).toBeNull();

    const wrong = seen.deliveryOtp === '0000' ? '1111' : '0000';
    await step(loser, 'deliver', 400, { otp: wrong });
    await step(loser, 'deliver', 200, { otp: seen.deliveryOtp });
    await step(loser, 'deliver', 409, { otp: seen.deliveryOtp }); // cannot be delivered (and paid) twice
    return loser;
  }

  // ------------------------------------------------------------ rejected once, then ordered again
  await addToCart(2);
  const refused = await order('journey-refused');
  expect(await stock()).toBe(18);
  await post(`/v1/wholesaler/orders/${refused.id}/reject`, far.token, { reason: 'Not mine' }, 404);
  await post(`/v1/wholesaler/orders/${refused.id}/reject`, near.token, { reason: 'Damaged' });
  expect(await stock()).toBe(20);
  await addToCart(2);
  const normal = await order('journey-normal');
  const firstRider = await fulfil(normal.id, near);
  const done = await asShop(normal.id);
  expect(done).toMatchObject({ status: 'delivered', paymentMethod: 'normal', payLater: null, arriving: false });
  expect((await get('/v1/delivery/earnings', firstRider.token)).unpaidPaise).toBe(3_000);
  await post(`/v1/wholesaler/orders/${normal.id}/settled`, near.token);

  // ------------------------------------------------------------ a Pay Later order
  await addToCart(1);
  const payLater = { paymentMethod: 'pay_later', payLaterDays: 15 };
  const tryOrder = (key: string, want: number) => post('/v1/orders', shop.token, { addressId: address.id, idempotencyKey: key, ...payLater }, want);
  expect((await tryOrder('journey-no-account', 409)).code).toBe('PAY_LATER_UNAVAILABLE');
  await post('/v1/admin/pay-later/accounts', admin, { retailerId: shop.id, wholesalerId: near.id, creditLimitPaise: 150_000, dueDays: 15 }, 201);
  expect(await get(`/v1/pay-later/quote?shopId=${near.id}`, shop.token)).toEqual({ allowed: true, dueDays: 15, reason: null });
  const credit = await order('journey-credit', payLater);
  await addToCart(1);
  expect((await tryOrder('journey-over-limit', 409)).code).toBe('PAY_LATER_LIMIT');

  // Cancelling frees the credit and the order can be placed again.
  await post(`/v1/orders/${credit.id}/cancel`, shop.token, { reason: 'Wrong item' });
  const bill = await order('journey-credit-again', payLater);
  const pay = (amountPaise: number, idempotencyKey: string, want = 201) =>
    post(`/v1/admin/pay-later/bills/${bill.id}/payments`, admin, { amountPaise, method: 'upi', idempotencyKey }, want);
  expect((await pay(100, 'journey-too-early', 409)).code).toBe('NOT_DELIVERED');
  await fulfil(bill.id, near);

  // Everyone sees the same amount owed, and the retailer cannot leave without paying.
  expect((await asShop(bill.id)).payLater).toMatchObject({ state: 'due', remainingPaise: bill.totalPaise });
  expect((await get('/v1/pay-later', shop.token)).totals.owedPaise).toBe(bill.totalPaise);
  expect((await get('/v1/wholesaler/pay-later', near.token)).totals.owedPaise).toBe(bill.totalPaise);
  expect((await get('/v1/wholesaler/pay-later', far.token)).items).toHaveLength(0);
  expect((await get('/v1/admin/pay-later/accounts', admin)).totals.owedPaise).toBe(bill.totalPaise);
  expect((await post('/v1/me/delete-account', shop.token, { confirm: true }, 409)).code).toBe('HAS_BALANCE');

  await pay(1_000, 'journey-part-payment');
  await pay(1_000, 'journey-part-payment'); // a double click counts once
  expect((await asShop(bill.id)).payLater).toMatchObject({ paidPaise: 1_000 });
  expect((await pay(bill.totalPaise, 'journey-too-much', 409)).code).toBe('OVERPAYMENT');
  expect((await pay(bill.totalPaise - 1_000, 'journey-the-rest')).state).toBe('paid');

  // ------------------------------------------------------------ the money adds up
  // Goods for 3,000 points: 5% commission plus two delivery fees of 40. How it was settled makes no difference.
  const { balance, toReceive } = await get('/v1/wholesaler/finance', near.token);
  expect(balance).toMatchObject({ deliveredOrders: 2, commissionDuePaise: 15_000 + 2 * 4_000 });
  expect(toReceive).toEqual([]);
  expect(await stock()).toBe(17);
  // Two deliveries, each paid once, whichever rider made them.
  const earned = await Promise.all([rider, rider2].map((r) => get('/v1/delivery/earnings', r.token)));
  expect(earned.reduce((sum: number, e: Json) => sum + e.unpaidPaise, 0)).toBe(6_000);
  expect(bill.totalPaise).toBe(104_000); // goods plus the delivery fee

  // ------------------------------------------------------------ a new phone, then leaving
  const login = { login: '9812345601', password: PASSWORD, app: 'partpoint', deviceId: 'ravi-new-phone' };
  const second = await call('POST', '/v1/auth/login/password', undefined, 200, login);
  expect((await get(`/v1/orders/${bill.id}`, second.tokens.accessToken, 403)).code).toBe('LOGIN_PENDING');
  await asShop(bill.id); // the old phone still works
  const { loginRequests } = await get(`/v1/admin/users/${shop.id}`, admin);
  await post(`/v1/admin/users/${shop.id}/logins/${loginRequests[0].id}/approve`, admin);
  await get(`/v1/orders/${bill.id}`, shop.token, 401);
  expect((await get(`/v1/orders/${bill.id}`, second.tokens.accessToken)).payLater.state).toBe('paid');

  await post('/v1/me/delete-account', second.tokens.accessToken, { confirm: true }, 204);
  await call('POST', '/v1/auth/login/password', undefined, 401, login);
  // The bill stays in the records after the retailer has left.
  expect((await get('/v1/admin/pay-later/bills?state=paid', admin)).items).toHaveLength(1);

  // No SMS or email code was sent at any point.
  expect(messaging.sent).toHaveLength(0);
});
