import { and, eq, isNull, sql } from 'drizzle-orm';
import type { FastifyBaseLogger } from 'fastify';
import type { z } from 'zod';
import type { Database } from '../../db/index.js';
import { deliveryProfiles, retailerProfiles, users, wholesalerProfiles } from '../../db/schema.js';
import { audit } from '../../lib/audit.js';
import { isUniqueViolation } from '../../lib/db-errors.js';
import { AppError, conflict, forbidden, tooManyRequests, unauthorized } from '../../lib/errors.js';
import type { Messaging } from '../../lib/messaging.js';
import { burnPasswordCheck, hashPassword, verifyPassword } from '../../lib/password.js';
import { verifyTotp, type SecretBox } from '../../lib/totp.js';
import { phoneSchema } from './auth.schemas.js';
import type {
  emailLoginBody,
  passwordLoginBody,
  registerPasswordBody,
  emailVerifyBody,
  otpVerifyBody,
  passwordResetBody,
  ProfileInput,
  registerEmailBody,
  registerPhoneBody,
} from './auth.schemas.js';
import type { OtpService } from './otp.service.js';
import type { SessionContext, SessionService, TokenPair } from './session.service.js';
import { APP_ROLES, type ClientApp, type Role, type TokenSigner } from './tokens.js';

type UserRow = typeof users.$inferSelect;

export interface PublicUser {
  id: string;
  role: Role;
  status: 'pending' | 'approved' | 'blocked';
  name: string;
  phone: string | null;
  email: string | null;
  emailVerified: boolean;
  createdAt: string;
}

export function toPublicUser(u: UserRow): PublicUser {
  return {
    id: u.id,
    role: u.role,
    status: u.status,
    name: u.name,
    phone: u.phone,
    email: u.email,
    emailVerified: u.emailVerifiedAt !== null,
    createdAt: u.createdAt.toISOString(),
  };
}

export interface RequestMeta {
  ip?: string;
  userAgent?: string;
}

export type OtpLoginResult =
  | { status: 'authenticated'; user: PublicUser; tokens: TokenPair }
  | { status: 'registration_required'; registrationToken: string };

function assertRoleAllowedInApp(role: Role, app: ClientApp): void {
  if (!APP_ROLES[app].includes(role)) {
    throw forbidden('WRONG_APP', 'This account cannot sign in to this app');
  }
}

const MAX_FAILED_LOGINS = 10;
const FAILED_LOGIN_WINDOW_MS = 15 * 60 * 1000;

export class AuthService {
  constructor(
    private readonly db: Database,
    private readonly otp: OtpService,
    private readonly sessions: SessionService,
    private readonly signer: TokenSigner,
    private readonly messaging: Messaging,
    private readonly consentVersion: string,
    private readonly log: FastifyBaseLogger,
    private readonly secretBox: SecretBox,
  ) {}

  /** Adds this attempt to the account's count for the current window and returns the new count. */
  private async countLoginAttempt(userId: string): Promise<number> {
    const expired = sql`(${users.failedLoginsResetAt} IS NULL OR ${users.failedLoginsResetAt} <= now())`;
    const [row] = await this.db
      .update(users)
      .set({
        failedLogins: sql`CASE WHEN ${expired} THEN 1 ELSE LEAST(${users.failedLogins} + 1, 32000) END`,
        failedLoginsResetAt: sql`CASE WHEN ${expired} THEN now() + make_interval(secs => ${FAILED_LOGIN_WINDOW_MS / 1000}) ELSE ${users.failedLoginsResetAt} END`,
      })
      .where(eq(users.id, userId))
      .returning({ n: users.failedLogins });
    return row?.n ?? 0;
  }

  // ---------------------------------------------------------------- phone OTP

  async requestPhoneOtp(phone: string, meta: RequestMeta): Promise<void> {
    const code = await this.otp.issue({ channel: 'sms', target: phone, purpose: 'login', ...ip(meta) });
    if (code) await this.deliver(() => this.messaging.sms.sendOtp(phone, code));
  }

  async verifyPhoneOtp(input: z.infer<typeof otpVerifyBody>, meta: RequestMeta): Promise<OtpLoginResult> {
    await this.otp.verify(input.phone, 'login', input.code);

    const user = await this.findActiveBy('phone', input.phone);
    if (!user) {
      return { status: 'registration_required', registrationToken: await this.signer.signRegistration(input.phone) };
    }
    this.assertCanSignIn(user, input.app);
    if (!user.phoneVerifiedAt) {
      await this.db.update(users).set({ phoneVerifiedAt: new Date() }).where(eq(users.id, user.id));
    }
    const tokens = await this.sessions.create(user, ctx(input, meta));
    return { status: 'authenticated', user: toPublicUser(user), tokens };
  }

  async registerWithPhone(
    input: z.infer<typeof registerPhoneBody>,
    meta: RequestMeta,
  ): Promise<{ user: PublicUser; tokens: TokenPair }> {
    const { phone } = await this.signer.verifyRegistration(input.registrationToken);
    assertRoleAllowedInApp(input.profile.role, input.app);

    const user = await this.createUser({
      name: input.name,
      phone,
      email: input.email ?? null,
      passwordHash: null,
      phoneVerifiedAt: new Date(),
      profile: input.profile,
    });
    const tokens = await this.sessions.create(user, ctx(input, meta));
    return { user: toPublicUser(user), tokens };
  }

  // ---------------------------------------------------------------- password (both mobile apps)

  /** The account and its first login both wait for an admin. The phone number is not verified. */
  async registerWithPassword(
    input: z.infer<typeof registerPasswordBody>,
    meta: RequestMeta,
  ): Promise<{ user: PublicUser; tokens: TokenPair }> {
    assertRoleAllowedInApp(input.profile.role, input.app);
    const user = await this.createUser({
      name: input.name,
      phone: input.phone,
      email: null,
      username: input.username,
      passwordHash: await hashPassword(input.password),
      phoneVerifiedAt: null,
      profile: input.profile,
    });
    const tokens = await this.sessions.create(user, ctx(input, meta), { needsApproval: true });
    return { user: toPublicUser(user), tokens };
  }

  /**
   * Sign in with a user ID or mobile number. The session can do nothing until an admin approves
   * it. It does not affect the device already signed in, so knowing a password is not enough to
   * sign the real user out.
   */
  async loginWithPassword(
    input: z.infer<typeof passwordLoginBody>,
    meta: RequestMeta,
  ): Promise<{ user: PublicUser & { loginPending: boolean }; tokens: TokenPair }> {
    const invalid = () => unauthorized('INVALID_CREDENTIALS', 'Wrong user ID, mobile number or password');
    const phone = phoneSchema.safeParse(input.login);
    const user = phone.success
      ? await this.findActiveBy('phone', phone.data)
      : await this.findActiveBy('username', input.login.toLowerCase());
    if (!user?.passwordHash || user.role === 'admin') {
      await burnPasswordCheck(input.password);
      throw invalid();
    }
    // Wrong passwords per account, on top of the per-IP limits. Counted in the database before the
    // slow check, in one statement, so parallel guesses, restarts and extra API containers cannot
    // slip past the limit.
    if ((await this.countLoginAttempt(user.id)) > MAX_FAILED_LOGINS) {
      throw tooManyRequests('TOO_MANY_LOGINS', 'Too many wrong passwords. Try again in 15 minutes');
    }
    if (!(await verifyPassword(user.passwordHash, input.password))) throw invalid();
    await this.db.update(users).set({ failedLogins: 0, failedLoginsResetAt: null }).where(eq(users.id, user.id));

    this.assertCanSignIn(user, input.app);
    const tokens = await this.sessions.create(user, ctx(input, meta), { needsApproval: true });
    const loginPending = user.status === 'approved';
    // The details stay hidden until the login is approved.
    const shown = loginPending ? { ...toPublicUser(user), status: 'pending' as const, phone: null, email: null } : toPublicUser(user);
    return { user: { ...shown, loginPending }, tokens };
  }

  // ---------------------------------------------------------------- email + password

  async registerWithEmail(input: z.infer<typeof registerEmailBody>, meta: RequestMeta): Promise<PublicUser> {
    assertRoleAllowedInApp(input.profile.role, input.app);
    const user = await this.createUser({
      name: input.name,
      phone: input.phone ?? null,
      email: input.email,
      passwordHash: await hashPassword(input.password),
      phoneVerifiedAt: null,
      profile: input.profile,
    });
    await this.sendEmailCode(user.email as string, 'verify_email', meta);
    return toPublicUser(user);
  }

  /** Always succeeds from the caller's view, so it cannot be used to discover accounts. */
  async requestEmailVerification(email: string, meta: RequestMeta): Promise<void> {
    const user = await this.findActiveBy('email', email);
    if (!user || user.emailVerifiedAt) return;
    await this.sendEmailCode(email, 'verify_email', meta, { silentRateLimit: true });
  }

  async verifyEmail(
    input: z.infer<typeof emailVerifyBody>,
    meta: RequestMeta,
  ): Promise<{ user: PublicUser; tokens: TokenPair }> {
    await this.otp.verify(input.email, 'verify_email', input.code);
    const user = await this.findActiveBy('email', input.email);
    if (!user) throw unauthorized('INVALID_CREDENTIALS', 'Invalid email or password');

    const [verified] = await this.db
      .update(users)
      .set({ emailVerifiedAt: user.emailVerifiedAt ?? new Date() })
      .where(eq(users.id, user.id))
      .returning();
    const fresh = verified ?? user;
    this.assertCanSignIn(fresh, input.app);
    const tokens = await this.sessions.create(fresh, ctx(input, meta));
    return { user: toPublicUser(fresh), tokens };
  }

  async loginWithEmail(
    input: z.infer<typeof emailLoginBody>,
    meta: RequestMeta,
  ): Promise<{ user: PublicUser; tokens: TokenPair } | { status: 'totp_required'; challengeToken: string }> {
    const user = await this.findActiveBy('email', input.email);
    if (!user?.passwordHash) {
      await burnPasswordCheck(input.password);
      throw unauthorized('INVALID_CREDENTIALS', 'Invalid email or password');
    }
    if (!(await verifyPassword(user.passwordHash, input.password))) {
      throw unauthorized('INVALID_CREDENTIALS', 'Invalid email or password');
    }
    if (!user.emailVerifiedAt) throw forbidden('EMAIL_NOT_VERIFIED', 'Verify your email address to continue');
    this.assertCanSignIn(user, input.app);
    if (user.role === 'admin' && user.totpEnabledAt) {
      // Second step: POST /v1/auth/login/totp with this challenge and a code from the authenticator app.
      return { status: 'totp_required', challengeToken: await this.signer.signMfaChallenge(user.id) };
    }
    // An admin without 2FA gets a session that can only set 2FA up (enforced by the auth guard).
    const tokens = await this.sessions.create(user, ctx(input, meta));
    return { user: toPublicUser(user), tokens };
  }

  async loginWithTotp(
    input: { challengeToken: string; code: string; deviceId: string },
    meta: RequestMeta,
  ): Promise<{ user: PublicUser; tokens: TokenPair }> {
    const { userId } = await this.signer.verifyMfaChallenge(input.challengeToken);
    const [user] = await this.db
      .select()
      .from(users)
      .where(and(eq(users.id, userId), isNull(users.deletedAt)));
    if (!user?.totpSecret || !user.totpEnabledAt) throw unauthorized('INVALID_TOKEN', 'Invalid sign-in challenge');
    this.assertCanSignIn(user, 'admin');

    const step = verifyTotp(this.secretBox.open(user.totpSecret), input.code, user.totpLastStep);
    if (step === null) throw unauthorized('TOTP_INVALID', 'Invalid authentication code');
    // Record the step atomically: two requests with the same code cannot both succeed.
    const claimed = await this.db
      .update(users)
      .set({ totpLastStep: step })
      .where(and(eq(users.id, user.id), sql`(${users.totpLastStep} IS NULL OR ${users.totpLastStep} < ${step})`))
      .returning({ id: users.id });
    if (claimed.length === 0) throw unauthorized('TOTP_INVALID', 'Invalid authentication code');

    const tokens = await this.sessions.create(user, ctx({ app: 'admin', deviceId: input.deviceId }, meta), { mfa: true });
    return { user: toPublicUser(user), tokens };
  }

  /** Always succeeds from the caller's view, so it cannot be used to discover accounts. */
  async forgotPassword(email: string, meta: RequestMeta): Promise<void> {
    const user = await this.findActiveBy('email', email);
    if (!user || user.status === 'blocked') return;
    await this.sendEmailCode(email, 'reset_password', meta, { silentRateLimit: true });
  }

  async resetPassword(input: z.infer<typeof passwordResetBody>, meta: RequestMeta): Promise<void> {
    await this.otp.verify(input.email, 'reset_password', input.code);
    const user = await this.findActiveBy('email', input.email);
    if (!user) throw unauthorized('INVALID_CREDENTIALS', 'Invalid email or password');

    const passwordHash = await hashPassword(input.newPassword);
    await this.db.transaction(async (tx) => {
      await tx
        .update(users)
        // Receiving the code proves control of the inbox.
        .set({ passwordHash, emailVerifiedAt: user.emailVerifiedAt ?? new Date() })
        .where(eq(users.id, user.id));
      await this.sessions.revokeAllForUser(user.id, tx);
      await audit(tx, { actorId: user.id, action: 'user.password_reset', entity: 'user', entityId: user.id, ...ip(meta) });
    });
  }

  // ---------------------------------------------------------------- sessions

  refresh(refreshToken: string, deviceId: string, meta: RequestMeta): Promise<TokenPair> {
    return this.sessions.rotate(refreshToken, deviceId, meta.ip);
  }

  logout(refreshToken: string): Promise<void> {
    return this.sessions.revokeByToken(refreshToken);
  }

  // ---------------------------------------------------------------- helpers

  private assertCanSignIn(user: UserRow, app: ClientApp): void {
    if (user.status === 'blocked') throw forbidden('ACCOUNT_BLOCKED', 'This account has been blocked');
    assertRoleAllowedInApp(user.role, app);
  }

  private async findActiveBy(field: 'phone' | 'email' | 'username', value: string): Promise<UserRow | undefined> {
    const [user] = await this.db
      .select()
      .from(users)
      .where(and(eq(users[field], value), isNull(users.deletedAt)))
      .limit(1);
    return user;
  }

  private async createUser(input: {
    name: string;
    phone: string | null;
    email: string | null;
    username?: string;
    passwordHash: string | null;
    phoneVerifiedAt: Date | null;
    profile: ProfileInput;
  }): Promise<UserRow> {
    const { profile } = input;
    try {
      return await this.db.transaction(async (tx) => {
        const [user] = await tx
          .insert(users)
          .values({
            role: profile.role,
            status: 'pending',
            name: input.name,
            phone: input.phone,
            email: input.email,
            username: input.username ?? null,
            passwordHash: input.passwordHash,
            phoneVerifiedAt: input.phoneVerifiedAt,
            consentAt: new Date(),
            consentVersion: this.consentVersion,
          })
          .returning();
        if (!user) throw new Error('user insert returned no row');

        switch (profile.role) {
          case 'retailer':
            await tx
              .insert(retailerProfiles)
              .values({ userId: user.id, shopName: profile.shopName, gstin: profile.gstin ?? null });
            break;
          case 'wholesaler':
            await tx.insert(wholesalerProfiles).values({
              userId: user.id,
              businessName: profile.businessName,
              gstin: profile.gstin ?? null,
              addressLine: profile.addressLine,
              city: profile.city,
              state: profile.state,
              pincode: profile.pincode,
              latitude: profile.latitude ?? null,
              longitude: profile.longitude ?? null,
            });
            break;
          case 'delivery':
            await tx.insert(deliveryProfiles).values({
              userId: user.id,
              vehicleType: profile.vehicleType,
              vehicleNumber: profile.vehicleNumber,
            });
            break;
        }
        return user;
      });
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw conflict('ACCOUNT_EXISTS', 'An account with this mobile number, user ID or email already exists');
      }
      throw err;
    }
  }

  private async sendEmailCode(
    email: string,
    purpose: 'verify_email' | 'reset_password',
    meta: RequestMeta,
    opts: { silentRateLimit?: boolean } = {},
  ): Promise<void> {
    let code: string | null;
    try {
      code = await this.otp.issue({ channel: 'email', target: email, purpose, ...ip(meta) });
    } catch (err) {
      // For anti-enumeration endpoints a rate-limit response would reveal that the account exists.
      if (opts.silentRateLimit && err instanceof AppError && err.statusCode === 429) return;
      throw err;
    }
    if (!code) return;
    const otpCode = code;
    const subject = purpose === 'verify_email' ? 'Verify your Rabzo email' : 'Reset your Rabzo password';
    const body =
      `Your Rabzo code is ${otpCode}. It expires in 5 minutes.\n\n` +
      'If you did not request this, you can ignore this email.';
    await this.deliver(() => this.messaging.mail.send(email, subject, body));
  }

  private async deliver(send: () => Promise<void>): Promise<void> {
    try {
      await send();
    } catch (err) {
      this.log.error({ err }, 'failed to deliver verification code');
      throw new AppError(503, 'DELIVERY_FAILED', 'Could not send the code. Please try again shortly');
    }
  }
}

const ip = (meta: RequestMeta) => (meta.ip ? { ip: meta.ip } : {});

function ctx(input: { app: ClientApp; deviceId: string }, meta: RequestMeta): SessionContext {
  return {
    app: input.app,
    deviceId: input.deviceId,
    ...(meta.userAgent ? { userAgent: meta.userAgent } : {}),
    ...(meta.ip ? { ip: meta.ip } : {}),
  };
}
