import { and, eq, inArray, isNull, ne, sql } from 'drizzle-orm';
import type { FastifyBaseLogger } from 'fastify';
import type { Database } from '../../db/index.js';
import { deliveryProfiles, orders, pushTokens, users, wholesalerProfiles } from '../../db/schema.js';
import type { PushMessage, PushSender } from '../../lib/push.js';

type OrderStatus = (typeof orders.$inferSelect)['status'];

const rupees = (paise: number) => `₹${(paise / 100).toLocaleString('en-IN')}`;
type ClientApp = (typeof pushTokens.$inferSelect)['app'];

/** Who hears about each order status, and what they are told. No personal data goes into a push. */
const ORDER_PUSH: Partial<
  Record<OrderStatus, { to: ('retailer' | 'wholesaler' | 'delivery')[]; title: string; body: (n: string) => string }>
> = {
  // 'placed' goes to the admin panel's queue, not to a phone.
  forwarded: { to: ['wholesaler'], title: 'New order', body: (n) => `${n} is waiting for you to accept it` },
  accepted: { to: ['retailer'], title: 'Order confirmed', body: (n) => `${n} is being prepared` },
  packed: { to: ['retailer'], title: 'Order packed', body: (n) => `${n} is packed and awaiting pickup` },
  assigned: { to: ['delivery'], title: 'New delivery', body: (n) => `${n} is assigned to you` },
  picked_up: { to: ['retailer'], title: 'Order picked up', body: (n) => `${n} is on its way. Keep your delivery code ready` },
  out_for_delivery: { to: ['retailer'], title: 'Out for delivery', body: (n) => `${n} will reach you soon` },
  delivered: { to: ['retailer', 'wholesaler'], title: 'Order delivered', body: (n) => `${n} has been delivered` },
  cancelled: { to: ['retailer', 'wholesaler', 'delivery'], title: 'Order cancelled', body: (n) => `${n} was cancelled` },
};

/**
 * Sends push notifications after the response, so a slow or failing push never delays or
 * fails the request that caused it. Errors are logged; dead tokens are removed.
 */
export class NotificationService {
  private readonly inFlight = new Set<Promise<void>>();

  constructor(
    private readonly db: Database,
    private readonly sender: PushSender,
    private readonly log: FastifyBaseLogger,
  ) {}

  async registerToken(userId: string, app: ClientApp, token: string): Promise<void> {
    // A device token belongs to whoever signed in on that device most recently.
    await this.db
      .insert(pushTokens)
      .values({ userId, app, token })
      .onConflictDoUpdate({ target: pushTokens.token, set: { userId, app } });
  }

  async removeToken(userId: string, token: string): Promise<void> {
    await this.db.delete(pushTokens).where(and(eq(pushTokens.userId, userId), eq(pushTokens.token, token)));
  }

  /** Fire-and-forget. */
  notifyUsers(userIds: readonly string[], message: PushMessage): void {
    this.track(this.deliver(userIds, message));
  }

  /** Fire-and-forget: tells the parties of an order about its new status. */
  orderChanged(orderId: string, status: OrderStatus, extra: { alsoNotify?: string[] } = {}): void {
    this.track(
      (async () => {
        const rule = ORDER_PUSH[status];
        if (!rule) return;
        const [o] = await this.db
          .select({
            orderNumber: orders.orderNumber,
            retailerId: orders.retailerId,
            wholesalerId: orders.wholesalerId,
            deliveryPartnerId: orders.deliveryPartnerId,
          })
          .from(orders)
          .where(eq(orders.id, orderId));
        if (!o) return;
        const byRole = { retailer: o.retailerId, wholesaler: o.wholesalerId, delivery: o.deliveryPartnerId };
        const recipients = rule.to.map((r) => byRole[r]).filter((id): id is string => !!id);
        await this.deliver(recipients, {
          title: rule.title,
          body: rule.body(o.orderNumber),
          // The order number lets the app title and group the notification without a lookup.
          data: { type: 'order', orderId, status, orderNumber: o.orderNumber },
        });
        if (extra.alsoNotify?.length) {
          await this.deliver(extra.alsoNotify, {
            title: 'Delivery reassigned',
            body: `${o.orderNumber} has been reassigned`,
            data: { type: 'order', orderId, status: 'reassigned' },
          });
        }
      })(),
    );
  }

  /**
   * Fire-and-forget: offers a packed order to every available rider, as a ringing popup like a
   * ride or food-delivery app. The first to take it in the app gets it. [except] = a rider who
   * just gave it back. Only areas are sent, never addresses or phone numbers.
   */
  offerJob(orderId: string, except?: string): void {
    this.track(
      (async () => {
        const [o] = await this.db
          .select({
            orderNumber: orders.orderNumber,
            status: orders.status,
            partner: orders.deliveryPartnerId,
            pay: orders.deliveryEarningPaise,
            address: orders.addressSnapshot,
            businessName: wholesalerProfiles.businessName,
            city: wholesalerProfiles.city,
            itemCount: sql<number>`(SELECT count(*)::int FROM order_items oi WHERE oi.order_id = ${orders.id})`,
          })
          .from(orders)
          .innerJoin(wholesalerProfiles, eq(wholesalerProfiles.userId, orders.wholesalerId))
          .where(eq(orders.id, orderId));
        if (!o || o.status !== 'packed' || o.partner) return;
        const pay = o.pay ?? (await this.defaultRiderPay());
        const drop = o.address as { city?: string; pincode?: string };
        const riders = await this.riders({ onlineOnly: true, except });
        await this.deliver(riders, {
          title: pay > 0 ? `New delivery · Earn ${rupees(pay)}` : 'New delivery near you',
          body: `Pick up from ${o.businessName}, ${o.city}. Deliver to ${drop.city ?? ''} ${drop.pincode ?? ''}`.trim(),
          data: {
            type: 'job',
            orderId,
            orderNumber: o.orderNumber,
            earningPaise: String(pay),
            pickupName: o.businessName,
            pickupCity: o.city,
            dropCity: drop.city ?? '',
            dropPincode: drop.pincode ?? '',
            itemCount: String(o.itemCount),
          },
          // A job not seen within 10 minutes is probably taken; the app lists open jobs anyway.
          ttlSeconds: 600,
        });
      })(),
    );
  }

  /**
   * Fire-and-forget: a job was taken, assigned or cancelled, so its offer disappears from every
   * other rider's phone (notification and popup). [except] = the rider who now has it.
   */
  jobGone(orderId: string, except?: string): void {
    this.track(
      (async () => {
        const riders = await this.riders({ onlineOnly: false, except });
        await this.deliver(riders, { title: '', body: '', data: { type: 'job_gone', orderId }, silent: true, ttlSeconds: 600 });
      })(),
    );
  }

  private async riders(opts: { onlineOnly: boolean; except?: string | undefined }): Promise<string[]> {
    const rows = await this.db
      .select({ id: users.id })
      .from(users)
      .innerJoin(deliveryProfiles, eq(deliveryProfiles.userId, users.id))
      .where(
        and(
          eq(users.role, 'delivery'),
          eq(users.status, 'approved'),
          isNull(users.deletedAt),
          opts.onlineOnly ? eq(deliveryProfiles.isAvailable, true) : undefined,
          opts.except ? ne(users.id, opts.except) : undefined,
        ),
      );
    return rows.map((r) => r.id);
  }

  /** Rider pay for older orders that have none of their own. Set once settings exist (app.ts). */
  riderPayDefault: () => Promise<number> = () => Promise.resolve(0);

  private async defaultRiderPay(): Promise<number> {
    return this.riderPayDefault();
  }

  /** Resolves when every queued notification has finished (tests and graceful shutdown). */
  async idle(): Promise<void> {
    while (this.inFlight.size) await Promise.allSettled([...this.inFlight]);
  }

  private track(p: Promise<void>): void {
    const tracked = p
      .catch((err: unknown) => this.log.error({ err }, 'push notification failed'))
      .finally(() => this.inFlight.delete(tracked));
    this.inFlight.add(tracked);
  }

  private async deliver(userIds: readonly string[], message: PushMessage): Promise<void> {
    const unique = [...new Set(userIds)];
    if (unique.length === 0) return;
    const tokens = await this.db
      .select({ token: pushTokens.token })
      .from(pushTokens)
      .where(inArray(pushTokens.userId, unique));
    const dead: string[] = [];
    await Promise.all(
      tokens.map(async ({ token }) => {
        try {
          if ((await this.sender.send(token, message)) === 'invalid_token') dead.push(token);
        } catch (err) {
          this.log.warn({ err }, 'push to one device failed');
        }
      }),
    );
    if (dead.length) await this.db.delete(pushTokens).where(inArray(pushTokens.token, dead));
  }
}

declare module 'fastify' {
  interface FastifyInstance {
    notifications: NotificationService;
  }
}
