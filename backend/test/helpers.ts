import type { FastifyInstance } from 'fastify';
import { eq, sql } from 'drizzle-orm';
import { buildApp } from '../src/app.js';
import { loadEnv, type Env } from '../src/config/env.js';
import { createDb, type Database } from '../src/db/index.js';
import type { Messaging } from '../src/lib/messaging.js';
import { deliveryProfiles, users, wholesalerProfiles, retailerProfiles } from '../src/db/schema.js';
import type { PushMessage, PushResult, PushSender } from '../src/lib/push.js';
import { hashPassword } from '../src/lib/password.js';
import { hotp, newTotpSecret, SecretBox, timeStep } from '../src/lib/totp.js';
import type { PresignedUpload, Storage, StoredObject } from '../src/lib/storage.js';
import { testDatabaseUrl } from './global-setup.js';

/** Records pushes. Tokens starting with "dead" behave like uninstalled apps. */
export class FakePush implements PushSender {
  readonly sent: { token: string; message: PushMessage }[] = [];
  async send(token: string, message: PushMessage): Promise<PushResult> {
    if (token.startsWith('dead')) return 'invalid_token';
    this.sent.push({ token, message });
    return 'sent';
  }
  titlesFor(token: string): string[] {
    // Silent pushes (e.g. withdrawing a taken job) show nothing, so they have no title.
    return this.sent.filter((s) => s.token === token && !s.message.silent).map((s) => s.message.title);
  }
}

/** In-memory object store; tests "upload" with put(). */
export class FakeStorage implements Storage {
  readonly objects = new Map<string, StoredObject>();
  presignUpload(key: string, contentType: string, sizeBytes: number): PresignedUpload {
    const headers = { 'content-type': contentType, 'content-length': String(sizeBytes) };
    return { method: 'PUT', url: `https://r2.test/${key}?signed`, headers, expiresAt: new Date().toISOString() };
  }
  put(key: string, size = 20_000, contentType: string | null = 'image/webp') {
    this.objects.set(key, { size, contentType });
  }
  async head(key: string) {
    return this.objects.get(key) ?? null;
  }
  publicUrl(key: string) {
    return `https://img.test/${key}`;
  }
}

export const DEMO_PHONE = '+919000000001';
export const DEMO_OTP = '123456';

export function testEnv(overrides: Record<string, string> = {}): Env {
  return loadEnv({
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    DATABASE_URL: testDatabaseUrl(),
    JWT_SECRET: 'test-jwt-secret-000000000000000000000000',
    REFRESH_TOKEN_SECRET: 'test-refresh-secret-0000000000000000000000',
    OTP_SECRET: 'test-otp-secret-000000000000000000000000000',
    DEMO_PHONES: DEMO_PHONE,
    DEMO_OTP,
    // Most tests sign in with codes; password-login.test.ts covers the live setting (off).
    ALLOW_CODE_LOGIN: 'true',
    ...overrides,
  });
}

/** Records every message instead of sending it, so tests can read the codes. */
export class FakeMessaging implements Messaging {
  readonly sent: { to: string; code: string }[] = [];
  sms = { sendOtp: async (phone: string, code: string) => void this.sent.push({ to: phone, code }) };
  mail = {
    send: async (to: string, _subject: string, text: string) => {
      const code = /\b(\d{6})\b/.exec(text)?.[1] ?? '';
      this.sent.push({ to, code });
    },
  };
  lastCodeFor(to: string): string {
    const msg = this.sent.findLast((m) => m.to === to);
    if (!msg) throw new Error(`no message sent to ${to}`);
    return msg.code;
  }
}

export interface TestContext {
  app: FastifyInstance;
  db: Database;
  messaging: FakeMessaging;
  storage: FakeStorage;
  push: FakePush;
  /** Waits for fire-and-forget push notifications to finish. */
  pushes: () => Promise<void>;
  close: () => Promise<void>;
}

export async function createTestApp(
  envOverrides: Record<string, string> = {},
  opts: { realStorage?: boolean } = {},
): Promise<TestContext> {
  const env = testEnv(envOverrides);
  const { db, pool } = createDb(env.DATABASE_URL, 5);
  const messaging = new FakeMessaging();
  const storage = new FakeStorage();
  const push = new FakePush();
  const app = await buildApp({
    env,
    db,
    messaging,
    push,
    ...(opts.realStorage ? {} : { storage }),
    checks: { postgres: async () => void (await pool.query('SELECT 1')) },
  });
  return {
    app,
    db,
    messaging,
    storage,
    push,
    pushes: () => app.notifications.idle(),
    close: async () => {
      await app.close();
      await pool.end();
    },
  };
}

/** Shared authenticator secret for test admins (each admin has its own replay counter). */
export const ADMIN_TOTP_SECRET = newTotpSecret();

let seq = 0;
const PASSWORD = 'test-password-123';
let passwordHash: Promise<string> | undefined;

/**
 * Creates a user directly in the database (approved by default) and signs in through the API.
 * Returns the user id and an access token.
 */
export async function signIn(
  t: TestContext,
  role: 'admin' | 'retailer' | 'wholesaler' | 'delivery',
  opts: { status?: 'pending' | 'approved' | 'blocked'; name?: string; city?: string } = {},
): Promise<{ id: string; token: string }> {
  passwordHash ??= hashPassword(PASSWORD);
  const email = `${role}-${++seq}@partpoint.test`;
  const [user] = await t.db
    .insert(users)
    .values({
      role,
      status: opts.status ?? 'approved',
      name: opts.name ?? `${role} ${seq}`,
      email,
      passwordHash: await passwordHash,
      emailVerifiedAt: new Date(),
      // Admins sign in with a second factor; give test admins an authenticator.
      ...(role === 'admin'
        ? { totpSecret: new SecretBox(testEnv().OTP_SECRET).seal(ADMIN_TOTP_SECRET), totpEnabledAt: new Date() }
        : {}),
    })
    .returning({ id: users.id });
  const id = (user as { id: string }).id;
  if (role === 'wholesaler') {
    await t.db.insert(wholesalerProfiles).values({
      userId: id,
      businessName: opts.name ?? `Wholesaler ${seq}`,
      addressLine: '1 Market Road',
      city: opts.city ?? 'Pune',
      state: 'Maharashtra',
      pincode: '411001',
    });
  }
  if (role === 'retailer') await t.db.insert(retailerProfiles).values({ userId: id, shopName: `Shop ${seq}` });
  if (role === 'delivery') {
    await t.db.update(users).set({ phone: `+9190000${String(10000 + seq).slice(-5)}` }).where(eq(users.id, id));
    await t.db.insert(deliveryProfiles).values({ userId: id, vehicleType: 'bike', isAvailable: true });
  }

  const app = role === 'admin' ? 'admin' : role === 'delivery' ? 'delivery' : 'partpoint';
  const res = await t.app.inject({
    method: 'POST',
    url: '/v1/auth/login/email',
    payload: { email, password: PASSWORD, app, deviceId: `device-${seq}-xxxx` },
  });
  if (res.statusCode !== 200) throw new Error(`signIn failed: ${res.statusCode} ${res.body}`);
  if (role === 'admin') {
    const mfa = await t.app.inject({
      method: 'POST',
      url: '/v1/auth/login/totp',
      payload: { challengeToken: res.json().challengeToken, code: hotp(ADMIN_TOTP_SECRET, timeStep()), deviceId: `device-${seq}-xxxx` },
    });
    if (mfa.statusCode !== 200) throw new Error(`admin 2FA failed: ${mfa.statusCode} ${mfa.body}`);
    return { id, token: mfa.json().tokens.accessToken };
  }
  return { id, token: res.json().tokens.accessToken };
}

/** Thin inject wrapper: api(t).post(url, body, token). */
export function api(t: TestContext) {
  const call = (method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE') => (url: string, token?: string, payload?: unknown) =>
    t.app.inject({
      method,
      url,
      ...(payload !== undefined ? { payload: payload as object } : {}),
      ...(token ? { headers: { authorization: `Bearer ${token}` } } : {}),
    });
  return { get: call('GET'), post: call('POST'), put: call('PUT'), patch: call('PATCH'), del: call('DELETE') };
}

/** Empties every application table (migrations bookkeeping lives in another schema). */
export async function resetDb(db: Database): Promise<void> {
  const { rows } = await db.execute<{ tablename: string }>(
    sql`SELECT tablename FROM pg_tables WHERE schemaname = 'public'`,
  );
  if (rows.length === 0) return;
  const list = rows.map((r) => `"public"."${r.tablename}"`).join(', ');
  await db.execute(sql.raw(`TRUNCATE ${list} RESTART IDENTITY CASCADE`));
}

type Http = ReturnType<typeof api>;

/**
 * Creates and publishes a catalog product as the admin. Returns its id and variant ids, in the
 * order the variants were given.
 */
export async function catalogProduct(
  http: Http,
  adminToken: string,
  body: Record<string, unknown> & { variants: Record<string, unknown>[] },
): Promise<{ productId: string; variantIds: string[]; variantId: string }> {
  const res = await http.post('/v1/admin/products', adminToken, body);
  if (res.statusCode !== 201) throw new Error(`catalogProduct: ${res.statusCode} ${res.body}`);
  const p = res.json();
  const published = await http.post(`/v1/admin/products/${p.id}/publish`, adminToken);
  if (published.statusCode !== 200) throw new Error(`publish: ${published.statusCode} ${published.body}`);
  const byName = new Map<string, string>(p.variants.map((v: { name: string; id: string }) => [v.name, v.id]));
  const variantIds = body.variants.map((v) => byName.get(v.name as string) as string);
  return { productId: p.id, variantIds, variantId: variantIds[0] as string };
}

/** A wholesaler offers stock of a variant at a supply price. */
export async function supply(http: Http, wholesalerToken: string, variantId: string, supplyPricePaise: number, stockQty: number) {
  const res = await http.put(`/v1/wholesaler/catalog/variants/${variantId}/offer`, wholesalerToken, { supplyPricePaise, stockQty });
  if (res.statusCode !== 200) throw new Error(`supply: ${res.statusCode} ${res.body}`);
}

/** The admin forwards a whole order to one wholesaler. */
export async function forward(http: Http, adminToken: string, orderId: string, wholesalerId: string) {
  const res = await http.post(`/v1/admin/orders/${orderId}/forward`, adminToken, { wholesalerId });
  if (res.statusCode !== 200) throw new Error(`forward: ${res.statusCode} ${res.body}`);
  return res.json();
}
