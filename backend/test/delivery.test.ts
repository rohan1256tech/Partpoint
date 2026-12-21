import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { orders, pushTokens } from '../src/db/schema.js';
import { deliveryOtp } from '../src/modules/orders/delivery-otp.js';
import { api, catalogProduct, createTestApp, resetDb, signIn, testEnv, type TestContext } from './helpers.js';

describe('delivery OTP', () => {
  it('is a stable 4-digit code per order', () => {
    const a = deliveryOtp('secret-a', '6f1c2c1e-0000-4000-8000-000000000001');
    expect(a).toMatch(/^\d{4}$/);
    expect(deliveryOtp('secret-a', '6f1c2c1e-0000-4000-8000-000000000001')).toBe(a);
    expect(deliveryOtp('secret-b', '6f1c2c1e-0000-4000-8000-000000000001')).not.toBe(a);
  });
});

let t: TestContext;
let http: ReturnType<typeof api>;
let admin: string;
let wholesaler: { id: string; token: string };
let retailer: { id: string; token: string };
let rider: { id: string; token: string };
let variantId: string;
let addressId: string;
const otpSecret = testEnv().OTP_SECRET;

beforeEach(async () => {
  t = await createTestApp();
  await resetDb(t.db);
  http = api(t);
  admin = (await signIn(t, 'admin')).token;
  wholesaler = await signIn(t, 'wholesaler', { name: 'Bharat Spares' });
  retailer = await signIn(t, 'retailer');
  rider = await signIn(t, 'delivery', { name: 'Raju' });

  const categoryId = (await http.post('/v1/admin/categories', admin, { name: 'Chargers' })).json().id;
  variantId = (
    await catalogProduct(http, admin, {
      wholesalerId: wholesaler.id,
      categoryId,
      name: '20W USB-C Fast Charger',
      variants: [{ name: 'White', mrpPaise: 45_000, pricePaise: 38_000, stockQty: 100 }],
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

/** A packed order, ready for assignment. */
async function packedOrder(): Promise<string> {
  await http.put(`/v1/cart/items/${variantId}`, retailer.token, { qty: 2 });
  const id = (await http.post('/v1/orders', retailer.token, { addressId, idempotencyKey: `k-${Math.random()}` })).json()
    .orders[0].id;
  await http.post(`/v1/wholesaler/orders/${id}/accept`, wholesaler.token);
  await http.post(`/v1/wholesaler/orders/${id}/pack`, wholesaler.token);
  return id;
}

describe('delivery flow', () => {
  it('runs from assignment to OTP-confirmed delivery and records earnings', async () => {
    await http.patch('/v1/admin/settings', admin, { deliveryEarningPaise: 3_000 });
    const id = await packedOrder();

    const partners = (await http.get('/v1/admin/delivery-partners?available=true', admin)).json().items;
    expect(partners).toMatchObject([{ id: rider.id, name: 'Raju', isAvailable: true, activeDeliveries: 0 }]);

    const assigned = await http.post(`/v1/admin/orders/${id}/assign`, admin, { deliveryPartnerId: rider.id });
    expect(assigned.json()).toMatchObject({ status: 'assigned', deliveryAccepted: false, deliveryPartner: { name: 'Raju' } });

    // The rider sees the job, with pickup point and drop address.
    expect((await http.get('/v1/delivery/orders?scope=active', rider.token)).json().items.map((o: { id: string }) => o.id)).toEqual([id]);
    const job = (await http.get(`/v1/delivery/orders/${id}`, rider.token)).json();
    expect(job.pickup).toMatchObject({ businessName: 'Bharat Spares', city: 'Pune' });
    expect(job.address).toMatchObject({ line1: 'Shop 4, Gandhi Market', contactPhone: '+919876543210' });
    expect(job.commissionPaise).toBeNull();
    expect(job.deliveryOtp).toBeNull();

    const early = await http.post(`/v1/delivery/orders/${id}/pickup`, rider.token);
    expect(early.json().code).toBe('ACCEPT_FIRST');
    expect((await http.post(`/v1/delivery/orders/${id}/accept`, rider.token)).json().deliveryAccepted).toBe(true);
    expect((await http.post(`/v1/delivery/orders/${id}/pickup`, rider.token)).json().status).toBe('picked_up');

    // The retailer now sees the handover code and who is bringing the goods.
    const forRetailer = (await http.get(`/v1/orders/${id}`, retailer.token)).json();
    const code = deliveryOtp(otpSecret, id);
    expect(forRetailer.deliveryOtp).toBe(code);
    expect(forRetailer.deliveryPartner).toMatchObject({ name: 'Raju', phone: expect.stringMatching(/^\+91/) });

    await http.post(`/v1/delivery/orders/${id}/out-for-delivery`, rider.token);
    const wrong = code === '0000' ? '1111' : '0000';
    const bad = await http.post(`/v1/delivery/orders/${id}/deliver`, rider.token, { otp: wrong });
    expect(bad.statusCode).toBe(400);
    expect(bad.json()).toMatchObject({ code: 'DELIVERY_OTP_INVALID', error: 'Wrong code. 9 attempt(s) left' });

    const done = await http.post(`/v1/delivery/orders/${id}/deliver`, rider.token, { otp: code });
    expect(done.statusCode).toBe(200);
    expect(done.json()).toMatchObject({ status: 'delivered', deliveredAt: expect.any(String) });
    expect(done.json().timeline.map((e: { status: string }) => e.status)).toEqual([
      'placed',
      'accepted',
      'packed',
      'assigned',
      'assigned',
      'picked_up',
      'out_for_delivery',
      'delivered',
    ]);

    // After delivery the rider keeps only the area, not the address, phone or pickup details.
    const after = (await http.get(`/v1/delivery/orders/${id}`, rider.token)).json();
    expect(after.address).toEqual({ city: 'Nashik', state: 'Maharashtra', pincode: '422001' });
    expect(after.pickup).toBeNull();
    expect((await http.get(`/v1/orders/${id}`, retailer.token)).json().deliveryOtp).toBeNull();

    const earnings = (await http.get('/v1/delivery/earnings', rider.token)).json();
    expect(earnings).toMatchObject({ todayPaise: 3_000, allTimePaise: 3_000, unpaidPaise: 3_000, deliveredCount: 1 });
    expect(earnings.recent[0]).toMatchObject({ orderId: id, amountPaise: 3_000, paidOut: false });
    expect((await http.get('/v1/delivery/orders?scope=history', rider.token)).json().items).toHaveLength(1);
  });

  it('only assigns packed orders to approved, available delivery partners', async () => {
    await http.put(`/v1/cart/items/${variantId}`, retailer.token, { qty: 2 });
    const placed = (await http.post('/v1/orders', retailer.token, { addressId, idempotencyKey: 'not-packed-1' })).json()
      .orders[0].id;
    expect((await http.post(`/v1/admin/orders/${placed}/assign`, admin, { deliveryPartnerId: rider.id })).statusCode).toBe(409);

    const id = await packedOrder();
    await http.patch('/v1/delivery/availability', rider.token, { isAvailable: false });
    const off = await http.post(`/v1/admin/orders/${id}/assign`, admin, { deliveryPartnerId: rider.id });
    expect(off.json().code).toBe('PARTNER_UNAVAILABLE');
    const notRider = await http.post(`/v1/admin/orders/${id}/assign`, admin, { deliveryPartnerId: retailer.id });
    expect(notRider.json().code).toBe('PARTNER_NOT_FOUND');
  });

  it('sends a declined job back to the queue and removes the rider’s access', async () => {
    const id = await packedOrder();
    await http.post(`/v1/admin/orders/${id}/assign`, admin, { deliveryPartnerId: rider.id });
    expect((await http.post(`/v1/delivery/orders/${id}/decline`, rider.token, { reason: 'Bike puncture' })).statusCode).toBe(204);

    const o = (await http.get(`/v1/admin/orders/${id}`, admin)).json();
    expect(o).toMatchObject({ status: 'packed', deliveryPartner: null });
    expect(o.timeline.at(-1)).toMatchObject({ status: 'packed', note: 'Declined by delivery partner: Bike puncture' });
    expect((await http.get(`/v1/delivery/orders/${id}`, rider.token)).statusCode).toBe(404);
  });

  it('keeps riders out of each other’s jobs and tells a replaced rider', async () => {
    const other = await signIn(t, 'delivery', { name: 'Suresh' });
    const id = await packedOrder();
    await http.post(`/v1/admin/orders/${id}/assign`, admin, { deliveryPartnerId: rider.id });
    await http.put('/v1/me/push-token', rider.token, { token: 'rider-device-token-0000000001' });

    expect((await http.get(`/v1/delivery/orders/${id}`, other.token)).statusCode).toBe(404);
    expect((await http.post(`/v1/delivery/orders/${id}/accept`, other.token)).statusCode).toBe(404);

    await http.post(`/v1/admin/orders/${id}/assign`, admin, { deliveryPartnerId: other.id });
    expect((await http.get(`/v1/delivery/orders/${id}`, rider.token)).statusCode).toBe(404);
    expect((await http.get(`/v1/delivery/orders/${id}`, other.token)).statusCode).toBe(200);
    await t.pushes();
    expect(t.push.titlesFor('rider-device-token-0000000001')).toContain('Delivery reassigned');
  });

  it('locks the code after the allowed wrong tries (10, or what the admin sets) until an admin resets it', async () => {
    const id = await packedOrder();
    await http.post(`/v1/admin/orders/${id}/assign`, admin, { deliveryPartnerId: rider.id });
    await http.post(`/v1/delivery/orders/${id}/accept`, rider.token);
    await http.post(`/v1/delivery/orders/${id}/pickup`, rider.token);
    const code = deliveryOtp(otpSecret, id);
    const wrong = code === '0000' ? '1111' : '0000';
    for (let i = 0; i < 4; i++) await http.post(`/v1/delivery/orders/${id}/deliver`, rider.token, { otp: wrong });

    // Four wrong tries still leave some; the admin lowers the limit and the next one is refused.
    expect((await http.patch('/v1/admin/settings', admin, { deliveryCodeTries: 4 })).statusCode).toBe(200);
    const locked = await http.post(`/v1/delivery/orders/${id}/deliver`, rider.token, { otp: code });
    expect(locked.statusCode).toBe(429);
    expect(locked.json().code).toBe('DELIVERY_OTP_LOCKED');

    expect((await http.get(`/v1/admin/orders/${id}`, admin)).json().deliveryOtpAttempts).toBe(4);
    expect((await http.get(`/v1/orders/${id}`, retailer.token)).json().deliveryOtpAttempts).toBeNull();
    await http.post(`/v1/admin/orders/${id}/reset-delivery-otp`, admin);
    expect((await http.post(`/v1/delivery/orders/${id}/deliver`, rider.token, { otp: code })).json().status).toBe('delivered');
  });

  it('keeps a rider online until their deliveries are finished', async () => {
    const id = await packedOrder();
    await http.post(`/v1/admin/orders/${id}/assign`, admin, { deliveryPartnerId: rider.id });
    const offline = () => http.patch('/v1/delivery/availability', rider.token, { isAvailable: false });
    expect((await offline()).json()).toMatchObject({ code: 'ACTIVE_DELIVERIES', error: 'Finish your delivery first, then go offline' });
    await http.post(`/v1/delivery/orders/${id}/accept`, rider.token);
    await http.post(`/v1/delivery/orders/${id}/pickup`, rider.token);
    expect((await offline()).statusCode).toBe(409);
    await http.post(`/v1/delivery/orders/${id}/deliver`, rider.token, { otp: deliveryOtp(otpSecret, id) });
    expect((await offline()).json()).toEqual({ isAvailable: false });
  });

  it('is closed to other roles', async () => {
    expect((await http.get('/v1/delivery/orders', retailer.token)).statusCode).toBe(403);
    expect((await http.get('/v1/admin/delivery-partners', rider.token)).statusCode).toBe(403);
  });
});

describe('open jobs (first rider to take it gets it)', () => {
  it('offers a packed order to every available rider; the first to take it wins', async () => {
    const other = await signIn(t, 'delivery', { name: 'Suresh' });
    await http.put('/v1/me/push-token', rider.token, { token: 'rider-device-token-0000000001' });
    await http.put('/v1/me/push-token', other.token, { token: 'other-rider-device-token-0001' });
    await http.patch('/v1/admin/settings', admin, { deliveryEarningPaise: 3_000 });
    const id = await packedOrder();
    await t.pushes();
    expect(t.push.titlesFor('rider-device-token-0000000001')).toEqual(['New delivery · 30 points']);
    expect(t.push.titlesFor('other-rider-device-token-0001')).toEqual(['New delivery · 30 points']);
    const offer = t.push.sent.find((p) => p.message.title === 'New delivery · 30 points')?.message;
    expect(offer?.data).toMatchObject({ type: 'job', orderId: id, earningPaise: '3000', dropCity: 'Nashik', itemCount: '1' });
    expect(offer?.ttlSeconds).toBe(600);
    // Areas only in the popup: no street address or phone numbers.
    expect(JSON.stringify(offer)).not.toMatch(/Gandhi Market|9876543210/);

    const jobs = (await http.get('/v1/delivery/jobs', other.token)).json().items;
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({ id, itemCount: 1, earningPaise: 3_000, drop: { city: 'Nashik', pincode: '422001' } });
    // Both addresses, so the rider can judge the trip; names and phones only once taken.
    expect(jobs[0]).toMatchObject({ pickup: { addressLine: '1 Market Road' }, drop: { line1: 'Shop 4, Gandhi Market' }, collectPaise: null });
    expect(JSON.stringify(jobs[0])).not.toMatch(/Ravi|9876543210/);

    const results = await Promise.all([
      http.post(`/v1/delivery/jobs/${id}/take`, rider.token),
      http.post(`/v1/delivery/jobs/${id}/take`, other.token),
    ]);
    expect(results.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    const loser = results.find((r) => r.statusCode === 409);
    expect(loser?.json().code).toBe('JOB_TAKEN');
    const winner = results.find((r) => r.statusCode === 200)?.json();
    expect(winner).toMatchObject({ status: 'assigned', deliveryAccepted: true, address: { line1: 'Shop 4, Gandhi Market' } });
    expect((await http.get('/v1/delivery/jobs', other.token)).json().items).toEqual([]);
    // The loser's popup is withdrawn, quietly.
    await t.pushes();
    const loserToken = loser === results[0] ? 'rider-device-token-0000000001' : 'other-rider-device-token-0001';
    expect(t.push.sent.filter((p) => p.token === loserToken && p.message.silent).map((p) => p.message.data)).toEqual([
      { type: 'job_gone', orderId: id },
    ]);

    const admin_ = (await http.get(`/v1/admin/orders/${id}`, admin)).json();
    expect(admin_.timeline.at(-1).note).toMatch(/^Taken by /);
  });

  it('puts a job back on offer when its rider gives it up before pickup', async () => {
    const id = await packedOrder();
    await http.post(`/v1/delivery/jobs/${id}/take`, rider.token);
    expect((await http.post(`/v1/delivery/orders/${id}/decline`, rider.token, { reason: 'Vehicle trouble' })).statusCode).toBe(204);
    expect((await http.get('/v1/delivery/jobs', rider.token)).json().items.map((j: { id: string }) => j.id)).toEqual([id]);
  });

  it('needs the rider to be online to take a job', async () => {
    const id = await packedOrder();
    await http.patch('/v1/delivery/availability', rider.token, { isAvailable: false });
    expect((await http.post(`/v1/delivery/jobs/${id}/take`, rider.token)).json().code).toBe('PARTNER_UNAVAILABLE');
    expect((await http.get('/v1/delivery/jobs', retailer.token)).statusCode).toBe(403);
  });
});

describe('when nobody takes a packed order', () => {
  const back = (id: string, minutes: number) =>
    t.db
      .update(orders)
      .set({ packedAt: new Date(Date.now() - minutes * 60_000), lastOfferedAt: new Date(Date.now() - minutes * 60_000) })
      .where(eq(orders.id, id));
  const attention = async () => (await http.get('/v1/admin/attention', admin)).json().orders;

  it('rings the riders again, then asks the admin, who can still assign anyone online', async () => {
    await http.put('/v1/me/push-token', rider.token, { token: 'rider-device-token-0000000001' });
    const id = await packedOrder();
    await t.pushes();
    expect(await t.app.delivery.sweep()).toEqual({ reoffered: 0, escalated: 0 }); // too soon
    await back(id, 3);
    const both = await Promise.all([t.app.delivery.sweep(), t.app.delivery.sweep()]); // two API processes
    expect(both.reduce((n, r) => n + r.reoffered, 0)).toBe(1);
    await t.pushes();
    expect(t.push.titlesFor('rider-device-token-0000000001')).toEqual(['New delivery near you', 'New delivery near you']);
    expect(await attention()).toEqual([]);

    await back(id, 6); // past the 5-minute search
    expect((await t.app.delivery.sweep()).escalated).toBe(1);
    expect(await attention()).toMatchObject([{ id, kind: 'no_rider' }]);
    expect((await http.get('/v1/admin/orders?status=packed', admin)).json().items[0].attention).toBe('no_rider');
    await http.post(`/v1/admin/orders/${id}/assign`, admin, { deliveryPartnerId: rider.id });
    expect(await attention()).toEqual([]);
    // The chosen rider does not answer: the admin hears about it again, and can choose another.
    await t.db.update(orders).set({ updatedAt: new Date(Date.now() - 6 * 60_000) }).where(eq(orders.id, id));
    expect(await attention()).toMatchObject([{ id, kind: 'rider_waiting' }]);
  });

  it('tells the admin at once when no rider is online, and offers it to the first who comes online', async () => {
    await http.patch('/v1/delivery/availability', rider.token, { isAvailable: false });
    await http.put('/v1/me/push-token', rider.token, { token: 'rider-device-token-0000000001' });
    const id = await packedOrder();
    await t.pushes();
    expect(await attention()).toMatchObject([{ id, kind: 'no_rider' }]);
    expect(t.push.titlesFor('rider-device-token-0000000001')).toEqual([]);
    await http.patch('/v1/delivery/availability', rider.token, { isAvailable: true });
    await t.pushes();
    expect(t.push.titlesFor('rider-device-token-0000000001')).toEqual(['New delivery near you']);
  });

  it('stops at 3 deliveries per rider, and offers the waiting order when one is finished', async () => {
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) {
      const id = await packedOrder();
      ids.push(id);
      expect((await http.post(`/v1/delivery/jobs/${id}/take`, rider.token)).statusCode).toBe(200);
    }
    await http.put('/v1/me/push-token', rider.token, { token: 'rider-device-token-0000000001' });
    const waiting = await packedOrder();
    await t.pushes();
    // The only rider is full: nobody rings, the admin knows.
    expect(t.push.titlesFor('rider-device-token-0000000001')).toEqual([]);
    expect(await attention()).toMatchObject([{ id: waiting, kind: 'no_rider' }]);
    expect((await http.post(`/v1/delivery/jobs/${waiting}/take`, rider.token)).json().code).toBe('TOO_MANY_JOBS');

    const first = ids[0] as string;
    await http.post(`/v1/delivery/orders/${first}/pickup`, rider.token);
    await http.post(`/v1/delivery/orders/${first}/deliver`, rider.token, { otp: deliveryOtp(otpSecret, first) });
    await t.pushes();
    expect(t.push.titlesFor('rider-device-token-0000000001')).toEqual(['New delivery near you']);
    expect((await http.post(`/v1/delivery/jobs/${waiting}/take`, rider.token)).statusCode).toBe(200);
  });
});

describe('push notifications', () => {
  it('tells each party about the order events that concern them', async () => {
    await http.put('/v1/me/push-token', retailer.token, { token: 'retailer-device-token-000001' });
    await http.put('/v1/me/push-token', wholesaler.token, { token: 'wholesaler-device-token-0001' });
    await http.put('/v1/me/push-token', rider.token, { token: 'rider-device-token-0000000001' });

    const id = await packedOrder();
    await http.post(`/v1/admin/orders/${id}/assign`, admin, { deliveryPartnerId: rider.id });
    await t.pushes();

    expect(t.push.titlesFor('wholesaler-device-token-0001')).toEqual(['New order']);
    expect(t.push.titlesFor('retailer-device-token-000001')).toEqual(['Order accepted', 'Order packed']);
    expect(t.push.titlesFor('rider-device-token-0000000001')).toEqual(['New delivery near you', 'New delivery']);
    const msg = t.push.sent.find((s) => s.message.title === 'New delivery')?.message;
    expect(msg?.data).toEqual({ type: 'order', orderId: id, status: 'assigned', orderNumber: expect.any(String) });
    // No personal data in pushes: just the order number.
    expect(msg?.body).toMatch(/^RZ-\d{8}-\d{6} is assigned to you$/);
  });

  it('tells a user when their account is approved', async () => {
    const pending = await signIn(t, 'retailer', { status: 'pending' });
    await http.put('/v1/me/push-token', pending.token, { token: 'pending-device-token-00000001' });
    await http.post(`/v1/admin/users/${pending.id}/approve`, admin, {});
    await t.pushes();
    expect(t.push.titlesFor('pending-device-token-00000001')).toEqual(['Account approved']);
  });

  it('forgets tokens of uninstalled apps', async () => {
    await http.put('/v1/me/push-token', wholesaler.token, { token: 'dead-device-token-0000000001' });
    await packedOrder();
    await t.pushes();
    expect(await t.db.select().from(pushTokens).where(eq(pushTokens.token, 'dead-device-token-0000000001'))).toEqual([]);
  });

  it('moves a device token to whoever signed in last', async () => {
    const token = 'shared-device-token-00000001';
    await http.put('/v1/me/push-token', retailer.token, { token });
    await http.put('/v1/me/push-token', wholesaler.token, { token });
    const rows = await t.db.select().from(pushTokens).where(eq(pushTokens.token, token));
    expect(rows.map((r) => r.userId)).toEqual([wholesaler.id]);
  });
});
