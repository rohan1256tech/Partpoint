import { and, desc, eq, inArray, isNull, notInArray, sql } from 'drizzle-orm';
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Database } from '../../db/index.js';
import { auditLogs, pushTokens, users } from '../../db/schema.js';
import { notFound } from '../../lib/errors.js';
import { parse } from '../../lib/validate.js';
import { currentUser, type Authenticate } from '../../plugins/auth.js';
import type { NotificationService } from '../notifications/notifications.service.js';

const AUDIENCES = ['retailer', 'wholesaler', 'delivery', 'all'] as const;
type Audience = (typeof AUDIENCES)[number];

export const announcementBody = z.object({
  audience: z.enum(AUDIENCES),
  // Short enough to show in full on a lock screen.
  title: z.string().trim().min(3).max(60),
  body: z.string().trim().min(3).max(200),
});

export interface Announcement {
  id: string;
  audience: Audience;
  title: string;
  body: string;
  recipients: number;
  devices: number;
  sentAt: string;
}

/**
 * Admin announcements: a push to every approved user of a role (or everyone). History is the
 * audit log itself, so there is one record of who sent what to whom.
 */
export class AnnouncementService {
  constructor(
    private readonly db: Database,
    private readonly notifications: NotificationService,
  ) {}

  private async audienceIds(audience: Audience): Promise<string[]> {
    const roles = audience === 'all' ? (['retailer', 'wholesaler', 'delivery'] as const) : ([audience] as const);
    const rows = await this.db
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.status, 'approved'), isNull(users.deletedAt), inArray(users.role, [...roles])));
    return rows.map((r) => r.id);
  }

  async send(adminId: string, input: z.infer<typeof announcementBody>, ip: string): Promise<Announcement> {
    const ids = await this.audienceIds(input.audience);
    const devices = ids.length
      ? (await this.db.select({ token: pushTokens.token }).from(pushTokens).where(inArray(pushTokens.userId, ids))).length
      : 0;

    const data = { audience: input.audience, title: input.title, body: input.body, recipients: ids.length, devices };
    // Recorded in the audit log, which is also the announcement history.
    const [row] = await this.db
      .insert(auditLogs)
      .values({ actorId: adminId, action: 'announcement.send', entity: 'announcement', data, ip })
      .returning({ id: auditLogs.id, at: auditLogs.createdAt });
    if (ids.length) {
      this.notifications.notifyUsers(ids, {
        title: input.title,
        body: input.body,
        data: { type: 'announcement', announcementId: String(row?.id) },
      });
    }
    return { id: String(row?.id), ...input, recipients: ids.length, devices, sentAt: (row?.at ?? new Date()).toISOString() };
  }

  /**
   * Removes an announcement from the history and from the notification tray of phones that still
   * show it. A push already read cannot be unread. The record stays in the audit log.
   */
  async remove(adminId: string, id: string, ip: string): Promise<void> {
    const [a] = (await this.history(500)).filter((h) => h.id === id);
    if (!a) throw notFound('ANNOUNCEMENT_NOT_FOUND', 'Announcement not found');
    await this.db
      .insert(auditLogs)
      .values({ actorId: adminId, action: 'announcement.delete', entity: 'announcement', entityId: id, data: { title: a.title }, ip });
    const ids = await this.audienceIds(a.audience);
    if (ids.length) {
      this.notifications.notifyUsers(ids, { title: '', body: '', data: { type: 'announcement_gone', announcementId: id }, silent: true });
    }
  }

  async history(limit = 50): Promise<Announcement[]> {
    const deleted = this.db
      .select({ id: auditLogs.entityId })
      .from(auditLogs)
      .where(eq(auditLogs.action, 'announcement.delete'));
    const rows = await this.db
      .select({ id: auditLogs.id, data: auditLogs.data, at: auditLogs.createdAt })
      .from(auditLogs)
      .where(and(eq(auditLogs.action, 'announcement.send'), notInArray(sql`${auditLogs.id}::text`, deleted)))
      .orderBy(desc(auditLogs.createdAt))
      .limit(limit);
    return rows.map((r) => {
      const d = (r.data ?? {}) as Partial<Announcement>;
      return {
        id: String(r.id),
        audience: (d.audience ?? 'all') as Audience,
        title: d.title ?? '',
        body: d.body ?? '',
        recipients: d.recipients ?? 0,
        devices: d.devices ?? 0,
        sentAt: r.at.toISOString(),
      };
    });
  }
}

/** Mounted at /v1/admin/announcements. */
export const adminAnnouncementRoutes: FastifyPluginAsync<{ announcements: AnnouncementService; authenticate: Authenticate }> = async (
  app,
  { announcements, authenticate },
) => {
  app.addHook('preHandler', authenticate({ roles: ['admin'] }));
  app.get('/', async () => ({ items: await announcements.history() }));
  // A few per hour is plenty; this stops an accidental double-send storm.
  app.post('/', { config: { rateLimit: { max: 10, timeWindow: '1 hour' } } }, async (req: FastifyRequest, reply) =>
    reply.status(201).send(await announcements.send(currentUser(req).id, parse(announcementBody, req.body), req.ip)),
  );
  app.delete('/:id', async (req: FastifyRequest, reply) => {
    const { id } = parse(z.object({ id: z.uuid() }), req.params);
    await announcements.remove(currentUser(req).id, id, req.ip);
    return reply.status(204).send();
  });
};
