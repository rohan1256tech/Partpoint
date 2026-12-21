import { randomInt } from 'node:crypto';
import { and, desc, eq, ilike, isNull, lt, or, sql, type SQL, gt, isNotNull, ne } from 'drizzle-orm';
import type { Database } from '../../db/index.js';
import { deliveryProfiles, retailerProfiles, users, wholesalerProfiles, pushTokens, sessions } from '../../db/schema.js';
import { audit } from '../../lib/audit.js';
import { hashPassword } from '../../lib/password.js';
import { escapeLike } from '../../lib/like.js';
import { decodeCursor, encodeCursor } from '../../lib/cursor.js';
import { conflict, notFound } from '../../lib/errors.js';
import { toPublicUser, type PublicUser } from '../auth/auth.service.js';
import type { SessionService } from '../auth/session.service.js';
import type { NotificationService } from '../notifications/notifications.service.js';
import type { Role } from '../auth/tokens.js';

type Status = 'pending' | 'approved' | 'blocked';

export interface UserWithProfile extends PublicUser {
  profile: Record<string, unknown> | null;
  statusReason: string | null;
}

export interface ListUsersQuery {
  status?: Status;
  role?: Exclude<Role, 'admin'>;
  /** Matches name, phone, email, shop or business name. */
  q?: string;
  limit: number;
  cursor?: string;
}

/** A list row: the account plus the business it represents, so the admin recognises it. */
export interface UserListItem extends PublicUser {
  businessName: string | null;
  /** An approved account with a sign-in waiting for approval. */
  loginPending: boolean;
}

export interface LoginRequest {
  id: string;
  createdAt: string;
  userAgent: string | null;
  ip: string | null;
}

export interface AdminUserDetail extends UserWithProfile {
  username: string | null;
  /** Sign-ins waiting for approval, newest first. */
  loginRequests: LoginRequest[];
  /** When the device now signed in was approved. */
  activeSince: string | null;
}

/** An approved account with at least one sign-in waiting for an admin. */
const hasPendingLogin = sql<boolean>`(users.status = 'approved' AND EXISTS (SELECT 1 FROM sessions ps
  WHERE ps.user_id = users.id AND ps.approved_at IS NULL AND ps.revoked_at IS NULL AND ps.expires_at > now()))`;

const pendingSessions = (userId: string) =>
  and(eq(sessions.userId, userId), isNull(sessions.approvedAt), isNull(sessions.revokedAt), gt(sessions.expiresAt, new Date()));

/** Easy to read out: no 0/O, 1/l/I. About 69 bits. */
const PASSWORD_CHARS = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';


export class UsersService {
  constructor(
    private readonly db: Database,
    private readonly sessions: SessionService,
    private readonly notifications: NotificationService,
  ) {}

  async getWithProfile(userId: string): Promise<UserWithProfile> {
    const [user] = await this.db
      .select()
      .from(users)
      .where(and(eq(users.id, userId), isNull(users.deletedAt)));
    if (!user) throw notFound('USER_NOT_FOUND', 'User not found');
    return { ...toPublicUser(user), statusReason: user.statusReason, profile: await this.profile(user.id, user.role) };
  }

  async getForAdmin(userId: string): Promise<AdminUserDetail> {
    const detail = await this.getWithProfile(userId);
    const [extra] = await this.db.select({ username: users.username }).from(users).where(eq(users.id, userId));
    const waiting = await this.db
      .select({ id: sessions.id, createdAt: sessions.createdAt, userAgent: sessions.userAgent, ip: sessions.ip })
      .from(sessions)
      .where(pendingSessions(userId))
      .orderBy(desc(sessions.createdAt))
      .limit(10);
    const [active] = await this.db
      .select({ at: sessions.approvedAt })
      .from(sessions)
      .where(and(eq(sessions.userId, userId), isNotNull(sessions.approvedAt), isNull(sessions.revokedAt), gt(sessions.expiresAt, new Date())))
      .orderBy(desc(sessions.approvedAt))
      .limit(1);
    return {
      ...detail,
      username: extra?.username ?? null,
      loginRequests: waiting.map((w) => ({ ...w, createdAt: w.createdAt.toISOString() })),
      activeSince: active?.at?.toISOString() ?? null,
    };
  }

  /**
   * Approves or rejects one sign-in. Approving it ends every other session of that user, so an
   * account is only ever signed in on one device. The row lock makes that hold for parallel calls.
   */
  async decideLogin(adminId: string, userId: string, sessionId: string, approve: boolean, ip: string): Promise<AdminUserDetail> {
    await this.db.transaction(async (tx) => {
      const [user] = await tx
        .select({ role: users.role, status: users.status })
        .from(users)
        .where(and(eq(users.id, userId), isNull(users.deletedAt)))
        .for('update');
      if (!user || user.role === 'admin') throw notFound('USER_NOT_FOUND', 'User not found');
      if (user.status !== 'approved') throw conflict('ACCOUNT_NOT_APPROVED', 'Approve the account first');

      const decided = await tx
        .update(sessions)
        .set(approve ? { approvedAt: new Date() } : { revokedAt: new Date() })
        .where(and(eq(sessions.id, sessionId), pendingSessions(userId)))
        .returning({ id: sessions.id });
      if (decided.length === 0) throw conflict('LOGIN_NOT_WAITING', 'This sign-in is no longer waiting. Refresh the page');
      if (approve) {
        await tx
          .update(sessions)
          .set({ revokedAt: new Date() })
          .where(and(eq(sessions.userId, userId), ne(sessions.id, sessionId), isNull(sessions.revokedAt)));
        // The replaced device must not keep getting this account's notifications.
        await tx.delete(pushTokens).where(eq(pushTokens.userId, userId));
      }
      await audit(tx, {
        actorId: adminId,
        action: approve ? 'user.login_approve' : 'user.login_reject',
        entity: 'user',
        entityId: userId,
        data: { sessionId },
        ip,
      });
    });
    return this.getForAdmin(userId);
  }

  /** Sets a random temporary password and signs the user out everywhere. */
  async resetPassword(adminId: string, userId: string, ip: string): Promise<string> {
    const password = Array.from({ length: 12 }, () => PASSWORD_CHARS[randomInt(PASSWORD_CHARS.length)]).join('');
    const passwordHash = await hashPassword(password);
    await this.db.transaction(async (tx) => {
      const changed = await tx
        .update(users)
        .set({ passwordHash })
        .where(and(eq(users.id, userId), ne(users.role, 'admin'), isNull(users.deletedAt)))
        .returning({ id: users.id });
      if (changed.length === 0) throw notFound('USER_NOT_FOUND', 'User not found');
      await this.sessions.revokeAllForUser(userId, tx);
      await tx.delete(pushTokens).where(eq(pushTokens.userId, userId));
      await audit(tx, { actorId: adminId, action: 'user.password_reset_by_admin', entity: 'user', entityId: userId, ip });
    });
    return password;
  }

  /** The wholesaler is standing in their shop: riders are sent to this point. */
  async setShopLocation(userId: string, at: { latitude: number; longitude: number }): Promise<UserWithProfile> {
    await this.db.update(wholesalerProfiles).set(at).where(eq(wholesalerProfiles.userId, userId));
    return this.getWithProfile(userId);
  }

  private async profile(userId: string, role: Role): Promise<Record<string, unknown> | null> {
    const pick = async <T extends Record<string, unknown>>(rows: Promise<T[]>) => {
      const [row] = await rows;
      if (!row) return null;
      const { userId: _id, createdAt: _c, updatedAt: _u, ...rest } = row;
      return rest;
    };
    switch (role) {
      case 'retailer':
        return pick(this.db.select().from(retailerProfiles).where(eq(retailerProfiles.userId, userId)));
      case 'wholesaler':
        return pick(this.db.select().from(wholesalerProfiles).where(eq(wholesalerProfiles.userId, userId)));
      case 'delivery': {
        // Live location is operational data, not part of the profile.
        const p = await pick(this.db.select().from(deliveryProfiles).where(eq(deliveryProfiles.userId, userId)));
        if (!p) return null;
        const { lastLatitude: _a, lastLongitude: _b, lastLocationAt: _c, ...rest } = p;
        return rest;
      }
      case 'admin':
        return null;
    }
  }

  /** Newest first, keyset-paginated. Admin accounts are never listed. */
  async list(q: ListUsersQuery): Promise<{ items: UserListItem[]; nextCursor: string | null }> {
    const filters: (SQL | undefined)[] = [isNull(users.deletedAt)];
    // "Pending" is everything waiting for an admin: new accounts and new sign-ins.
    if (q.status === 'pending') filters.push(or(eq(users.status, 'pending'), hasPendingLogin));
    else if (q.status) filters.push(eq(users.status, q.status));
    filters.push(q.role ? eq(users.role, q.role) : or(...(['retailer', 'wholesaler', 'delivery'] as const).map((r) => eq(users.role, r))));
    const business = sql<string | null>`coalesce(${retailerProfiles.shopName}, ${wholesalerProfiles.businessName})`;
    if (q.q) {
      const term = `%${escapeLike(q.q)}%`;
      filters.push(
        or(
          ilike(users.name, term),
          ilike(users.email, term),
          ilike(users.phone, term),
          ilike(users.username, term),
          ilike(retailerProfiles.shopName, term),
          ilike(wholesalerProfiles.businessName, term),
        ),
      );
    }
    if (q.cursor) {
      const { createdAt, id } = decodeCursor(q.cursor);
      filters.push(or(lt(users.createdAt, createdAt), and(eq(users.createdAt, createdAt), lt(users.id, id))));
    }
    const rows = await this.db
      .select({ user: users, businessName: business, loginPending: hasPendingLogin })
      .from(users)
      .leftJoin(retailerProfiles, eq(retailerProfiles.userId, users.id))
      .leftJoin(wholesalerProfiles, eq(wholesalerProfiles.userId, users.id))
      .where(and(...filters))
      .orderBy(desc(users.createdAt), desc(users.id))
      .limit(q.limit + 1);

    const page = rows.slice(0, q.limit);
    const last = page.at(-1);
    return {
      items: page.map((r) => ({ ...toPublicUser(r.user), businessName: r.businessName, loginPending: r.loginPending })),
      nextCursor: rows.length > q.limit && last ? encodeCursor(last.user.createdAt, last.user.id) : null,
    };
  }

  async setStatus(
    adminId: string,
    userId: string,
    next: Status,
    reason: string | null,
    ip: string,
  ): Promise<UserWithProfile> {
    await this.db.transaction(async (tx) => {
      const [user] = await tx
        .select({ id: users.id, role: users.role, status: users.status })
        .from(users)
        .where(and(eq(users.id, userId), isNull(users.deletedAt)))
        .for('update');
      if (!user || user.role === 'admin') throw notFound('USER_NOT_FOUND', 'User not found');

      const allowed: Record<Status, Status[]> = {
        pending: [],
        approved: ['pending', 'blocked'],
        blocked: ['pending', 'approved'],
      };
      if (!allowed[next].includes(user.status)) {
        throw conflict('INVALID_STATUS_TRANSITION', `Cannot change a ${user.status} user to ${next}`);
      }

      await tx
        .update(users)
        .set({
          status: next,
          statusReason: reason,
          ...(next === 'approved' ? { approvedBy: adminId, approvedAt: new Date() } : {}),
        })
        .where(eq(users.id, userId));
      if (next === 'approved' && user.status === 'pending') {
        // A new account has one waiting sign-in, from signing up: allow it too. If there are
        // several, the admin picks the right device.
        const waiting = await tx.select({ id: sessions.id }).from(sessions).where(pendingSessions(userId));
        if (waiting.length === 1 && waiting[0]) {
          await tx.update(sessions).set({ approvedAt: new Date() }).where(eq(sessions.id, waiting[0].id));
        }
      }
      // Blocking ends every session at once; the auth guard rejects in-flight access tokens too.
      if (next === 'blocked') await this.sessions.revokeAllForUser(userId, tx);
      await audit(tx, {
        actorId: adminId,
        action: next === 'approved' ? (user.status === 'blocked' ? 'user.unblock' : 'user.approve') : 'user.block',
        entity: 'user',
        entityId: userId,
        data: { from: user.status, to: next, ...(reason ? { reason } : {}) },
        ip,
      });
    });
    if (next === 'approved') {
      this.notifications.notifyUsers([userId], {
        title: 'Account approved',
        body: 'Your Rabzo account is approved. You can start using the app now.',
        data: { type: 'account', status: 'approved' },
      });
    }
    return this.getWithProfile(userId);
  }
}

