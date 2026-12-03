import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { users } from '../src/db/schema.js';
import { createTestApp, FakeMessaging, resetDb, signIn, testEnv, type TestContext } from './helpers.js';

// The live setting: no SMS or email codes.
let t: TestContext;
let app: Awaited<ReturnType<typeof buildApp>>;
let admin: string;

const PASSWORD = 'shop-pass-123';
const signup = {
  phone: '9812345678',
  username: 'Ravi.Mobile',
  password: PASSWORD,
  name: 'Ravi',
  consent: true,
  profile: { role: 'retailer', shopName: 'Ravi Mobiles' },
  app: 'partpoint',
  deviceId: 'device-one-1',
};

const call = async (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, token?: string, payload?: object) => {
  const res = await app.inject({ method, url, ...(token ? { headers: { authorization: `Bearer ${token}` } } : {}), ...(payload ? { payload } : {}) });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return { status: res.statusCode, body: (res.body ? res.json() : {}) as any };
};
const login = (deviceId: string, id = 'ravi.mobile', password = PASSWORD) =>
  call('POST', '/v1/auth/login/password', undefined, { login: id, password, app: 'partpoint', deviceId });
const canShop = async (token: string) => (await call('GET', '/v1/cart', token)).status === 200;

/** Signs up, and approves the account (which also allows that first device). */
async function approvedUser() {
  const { status, body } = await call('POST', '/v1/auth/register/password', undefined, signup);
  expect(status).toBe(201);
  const approved = await call('POST', `/v1/admin/users/${body.user.id}/approve`, admin, {});
  expect(approved.status).toBe(200);
  return { id: body.user.id as string, token: body.tokens.accessToken as string, refresh: body.tokens.refreshToken as string };
}

beforeEach(async () => {
  t = await createTestApp();
  await resetDb(t.db);
  admin = (await signIn(t, 'admin')).token;
  app = await buildApp({
    env: testEnv({ ALLOW_CODE_LOGIN: 'false' }),
    db: t.db,
    messaging: new FakeMessaging(),
    checks: { postgres: async () => {} },
  });
});

afterEach(async () => {
  await app.close();
});

describe('password login with admin approval', () => {
  it('opens the app on the first device once the account is approved', async () => {
    const { body } = await call('POST', '/v1/auth/register/password', undefined, signup);
    expect(await canShop(body.tokens.accessToken)).toBe(false);
    await call('POST', `/v1/admin/users/${body.user.id}/approve`, admin, {});
    expect(await canShop(body.tokens.accessToken)).toBe(true);
  });

  it('accepts the user ID or mobile number, and gives one error for any wrong detail', async () => {
    await approvedUser();
    expect((await login('device-two-2', 'RAVI.MOBILE')).status).toBe(200);
    expect((await login('device-two-2', '+91 98123 45678')).status).toBe(200);
    const wrong = await login('device-two-2', 'ravi.mobile', 'wrong-password');
    const unknown = await login('device-two-2', 'nobody.here');
    expect([wrong.status, unknown.status]).toEqual([401, 401]);
    expect(wrong.body.message ?? wrong.body.error).toBe(unknown.body.message ?? unknown.body.error);
  });

  it('keeps the first device working until the admin approves the second, then signs it out', async () => {
    const first = await approvedUser();
    const second = (await login('device-two-2')).body;
    expect(second.user).toMatchObject({ status: 'pending', loginPending: true, phone: null });
    expect(await canShop(first.token)).toBe(true);
    expect((await call('GET', '/v1/cart', second.tokens.accessToken)).body.code).toBe('LOGIN_PENDING');

    const pending = await call('GET', '/v1/admin/users?status=pending', admin);
    expect(pending.body.items).toMatchObject([{ id: first.id, status: 'approved', loginPending: true }]);
    expect((await call('GET', '/v1/admin/dashboard', admin)).body.users.pendingApprovals).toBe(1);
    const detail = (await call('GET', `/v1/admin/users/${first.id}`, admin)).body;
    expect(detail.loginRequests).toHaveLength(1);

    const url = `/v1/admin/users/${first.id}/logins/${detail.loginRequests[0].id}/approve`;
    expect((await call('POST', url, admin, {})).status).toBe(200);
    expect(await canShop(second.tokens.accessToken)).toBe(true);
    expect((await call('GET', '/v1/me', first.token)).status).toBe(401);
    const refresh = await call('POST', '/v1/auth/token/refresh', undefined, { refreshToken: first.refresh, deviceId: 'device-one-1' });
    expect(refresh.status).toBe(401);
    expect((await call('POST', url, admin, {})).status).toBe(409);
  });

  it('needs approval again after signing out, even on the same device', async () => {
    const first = await approvedUser();
    await call('POST', '/v1/auth/logout', undefined, { refreshToken: first.refresh });
    const again = (await login('device-one-1')).body.tokens;
    expect(await canShop(again.accessToken)).toBe(false);
    // Refreshing the tokens must not approve the sign-in.
    const refreshed = await call('POST', '/v1/auth/token/refresh', undefined, { refreshToken: again.refreshToken, deviceId: 'device-one-1' });
    expect(refreshed.status).toBe(200);
    expect(await canShop(refreshed.body.accessToken)).toBe(false);
  });

  it('lets an unapproved sign-in see only a name: no profile, pushes or account deletion', async () => {
    const first = await approvedUser();
    const token = (await login('device-two-2')).body.tokens.accessToken;
    expect((await call('GET', '/v1/me', token)).body).toMatchObject({ name: 'Ravi', status: 'pending', phone: null, profile: null, loginPending: true });
    // The exact error matters: a wrong address would also "fail" and prove nothing.
    const refused = { status: 403, body: { code: 'LOGIN_PENDING' } };
    expect(await call('PUT', '/v1/me/push-token', token, { token: 'x'.repeat(40) })).toMatchObject(refused);
    expect(await call('POST', '/v1/me/delete-account', token, { confirm: true })).toMatchObject(refused);
    const [row] = await t.db.select().from(users).where(eq(users.id, first.id));
    expect(row?.deletedAt).toBeNull();
    // The same two requests work on the approved phone, so the refusals above are real.
    expect((await call('PUT', '/v1/me/push-token', first.token, { token: 'x'.repeat(40) })).status).toBe(204);
    expect((await call('POST', '/v1/me/delete-account', first.token, { confirm: true })).status).toBe(204);
  });

  it('rejecting a sign-in ends only that one', async () => {
    const first = await approvedUser();
    const second = (await login('device-two-2')).body;
    const { loginRequests } = (await call('GET', `/v1/admin/users/${first.id}`, admin)).body;
    await call('POST', `/v1/admin/users/${first.id}/logins/${loginRequests[0].id}/reject`, admin, {});
    expect((await call('GET', '/v1/me', second.tokens.accessToken)).status).toBe(401);
    expect(await canShop(first.token)).toBe(true);
  });

  it('leaves exactly one device signed in when two are approved at the same moment', async () => {
    const first = await approvedUser();
    const a = (await login('device-two-2')).body.tokens.accessToken;
    const b = (await login('device-three-3')).body.tokens.accessToken;
    const { loginRequests } = (await call('GET', `/v1/admin/users/${first.id}`, admin)).body;
    const results = await Promise.all(
      loginRequests.map((r: { id: string }) => call('POST', `/v1/admin/users/${first.id}/logins/${r.id}/approve`, admin, {})),
    );
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect([await canShop(first.token), await canShop(a), await canShop(b)].filter(Boolean)).toHaveLength(1);
  });

  it('lets only an admin approve sign-ins and reset passwords', async () => {
    const first = await approvedUser();
    await login('device-two-2');
    const { loginRequests } = (await call('GET', `/v1/admin/users/${first.id}`, admin)).body;
    expect((await call('POST', `/v1/admin/users/${first.id}/logins/${loginRequests[0].id}/approve`, first.token, {})).status).toBe(403);
    expect((await call('POST', `/v1/admin/users/${first.id}/reset-password`, first.token, {})).status).toBe(403);
  });

  it('resets a password: signs out everywhere, the old one stops working', async () => {
    const first = await approvedUser();
    const { body } = await call('POST', `/v1/admin/users/${first.id}/reset-password`, admin, {});
    expect(body.password).toHaveLength(12);
    expect((await call('GET', '/v1/me', first.token)).status).toBe(401);
    expect((await login('device-one-1')).status).toBe(401);
    const fresh = await login('device-one-1', '9812345678', body.password);
    expect(fresh.status).toBe(200);
    expect(await canShop(fresh.body.tokens.accessToken)).toBe(false);
  });

  it('pauses sign-in after 10 wrong passwords, even when guessed in parallel', async () => {
    await approvedUser();
    const guesses = await Promise.all(Array.from({ length: 12 }, () => login('device-two-2', 'ravi.mobile', 'wrong-password')));
    expect(guesses.filter((g) => g.status === 401)).toHaveLength(10);
    expect((await login('device-two-2')).body.code).toBe('TOO_MANY_LOGINS');
  });

  it('turns off every way to sign in with a code, and email sign-in for non-admins', async () => {
    for (const path of ['otp/request', 'otp/verify', 'register/phone', 'register/email', 'email/verify', 'email/verify/request', 'password/forgot', 'password/reset']) {
      expect((await call('POST', `/v1/auth/${path}`, undefined, {})).body.code, path).toBe('CODE_LOGIN_OFF');
    }
    const email = { email: 'a@example.in', password: PASSWORD, deviceId: 'device-one-1' };
    expect((await call('POST', '/v1/auth/login/email', undefined, { ...email, app: 'partpoint' })).body.code).toBe('CODE_LOGIN_OFF');
    expect((await call('POST', '/v1/auth/login/email', undefined, { ...email, app: 'admin' })).status).toBe(401);
  });

  it('refuses a user ID or mobile number that is already used', async () => {
    await approvedUser();
    expect((await call('POST', '/v1/auth/register/password', undefined, { ...signup, phone: '9812345679' })).status).toBe(409);
    expect((await call('POST', '/v1/auth/register/password', undefined, { ...signup, username: 'someone.else' })).status).toBe(409);
    expect((await call('POST', '/v1/auth/register/password', undefined, { ...signup, username: '9812345670' })).status).toBe(400);
  });
});
