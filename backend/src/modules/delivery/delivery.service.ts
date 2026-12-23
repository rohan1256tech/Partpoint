import { and, asc, desc, eq, gte, isNotNull, isNull, sql, sum } from 'drizzle-orm';
import type { Database } from '../../db/index.js';
import { deliveryEarnings, deliveryProfiles, orderEvents, orders, replacementRequests, users, wholesalerProfiles } from '../../db/schema.js';
import type { AddressSnapshot } from '../addresses/addresses.js';
import { audit } from '../../lib/audit.js';
import { istBoundaries } from '../../lib/time.js';
import { AppError, badRequest, conflict, notFound, tooManyRequests } from '../../lib/errors.js';
import { checkDeliveryOtp } from '../orders/delivery-otp.js';
import type { OrderStatus } from '../orders/orders.service.js';
import type { NotificationService } from '../notifications/notifications.service.js';
import { distanceKm } from '../../lib/geo.js';
import { rupees } from '../../lib/money.js';
import type { SettingsService } from '../settings/settings.service.js';

type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];

export interface PartnerSummary {
  id: string;
  name: string;
  phone: string | null;
  vehicleType: string | null;
  vehicleNumber: string | null;
  isAvailable: boolean;
  activeDeliveries: number;
}

/**
 * A packed order no rider has taken yet, with where to collect it and where to take it, so a rider
 * can judge the trip. Names and phone numbers appear only once a rider takes the job.
 */
export interface OpenJob {
  id: string;
  orderNumber: string;
  itemCount: number;
  pickup: { businessName: string; addressLine: string; city: string; pincode: string; latitude: number | null; longitude: number | null };
  drop: { line1: string; line2: string | null; landmark: string | null; city: string; pincode: string; latitude: number | null; longitude: number | null };
  distanceKm: number | null;
  /** What the rider has to collect at the door for the shop, if anything. */
  collectPaise: number | null;
  earningPaise: number;
  readySince: string;
}

/** Amounts a rider collected for shops and has not handed over yet. */
export interface Collections {
  totalPaise: number;
  items: { orderId: string; orderNumber: string; amountPaise: number; collectedAt: string; shop: { id: string; name: string; city: string } }[];
}

export interface EarningsSummary {
  todayPaise: number;
  last7DaysPaise: number;
  thisMonthPaise: number;
  allTimePaise: number;
  unpaidPaise: number;
  deliveredCount: number;
  recent: { orderId: string; orderNumber: string; amountPaise: number; deliveredAt: string; paidOut: boolean }[];
}

const activeJobsOf = (partnerId: string) =>
  and(eq(orders.deliveryPartnerId, partnerId), sql`${orders.status} IN ('assigned', 'picked_up', 'out_for_delivery')`);

export class DeliveryService {
  constructor(
    private readonly db: Database,
    private readonly settings: SettingsService,
    private readonly otpSecret: string,
    private readonly notifications: NotificationService,
  ) {}

  // ================================================================ partners

  async listPartners(onlyAvailable: boolean): Promise<PartnerSummary[]> {
    const rows = await this.db
      .select({
        id: users.id,
        name: users.name,
        phone: users.phone,
        vehicleType: deliveryProfiles.vehicleType,
        vehicleNumber: deliveryProfiles.vehicleNumber,
        isAvailable: deliveryProfiles.isAvailable,
        activeDeliveries: sql<number>`(SELECT count(*)::int FROM orders o
          WHERE o.delivery_partner_id = ${users.id} AND o.status IN ('assigned', 'picked_up', 'out_for_delivery'))`,
      })
      .from(users)
      .innerJoin(deliveryProfiles, eq(deliveryProfiles.userId, users.id))
      .where(
        and(
          eq(users.role, 'delivery'),
          eq(users.status, 'approved'),
          isNull(users.deletedAt),
          onlyAvailable ? eq(deliveryProfiles.isAvailable, true) : undefined,
        ),
      )
      .orderBy(desc(deliveryProfiles.isAvailable), users.name);
    return rows;
  }

  async setAvailability(partnerId: string, isAvailable: boolean): Promise<{ isAvailable: boolean }> {
    await this.db.transaction(async (tx) => {
      // The same lock as claim(), so a job cannot be taken while the rider goes offline.
      await tx.select({ id: deliveryProfiles.userId }).from(deliveryProfiles).where(eq(deliveryProfiles.userId, partnerId)).for('update');
      if (!isAvailable) {
        const active = await tx.$count(orders, activeJobsOf(partnerId));
        if (active > 0) {
          throw conflict('ACTIVE_DELIVERIES', `Finish your ${active === 1 ? 'delivery' : `${active} deliveries`} first, then go offline`);
        }
      }
      await tx.update(deliveryProfiles).set({ isAvailable }).where(eq(deliveryProfiles.userId, partnerId));
    });
    if (isAvailable) await this.offerWaiting(partnerId);
    return { isAvailable };
  }

  // ================================================================ open jobs (Zomato-style)

  /** Packed orders without a rider, oldest first. Every approved rider sees the same list. */
  async openJobs(): Promise<OpenJob[]> {
    const { deliveryEarningPaise } = await this.settings.get();
    const rows = await this.db
      .select({
        id: orders.id,
        orderNumber: orders.orderNumber,
        address: orders.addressSnapshot,
        updatedAt: orders.updatedAt,
        riderPay: orders.deliveryEarningPaise,
        total: orders.totalPaise,
        method: orders.paymentMethod,
        shop: wholesalerProfiles,
        itemCount: sql<number>`(SELECT count(*)::int FROM order_items oi WHERE oi.order_id = ${orders.id})`,
      })
      .from(orders)
      .innerJoin(wholesalerProfiles, eq(wholesalerProfiles.userId, orders.wholesalerId))
      .where(and(eq(orders.status, 'packed'), isNull(orders.deliveryPartnerId)))
      .orderBy(orders.updatedAt)
      .limit(50);
    return rows.map((r) => {
      const a = r.address as AddressSnapshot;
      return {
        id: r.id,
        orderNumber: r.orderNumber,
        itemCount: r.itemCount,
        pickup: {
          businessName: r.shop.businessName,
          addressLine: r.shop.addressLine,
          city: r.shop.city,
          pincode: r.shop.pincode,
          latitude: r.shop.latitude,
          longitude: r.shop.longitude,
        },
        drop: {
          line1: a.line1,
          line2: a.line2,
          landmark: a.landmark,
          city: a.city,
          pincode: a.pincode,
          latitude: a.latitude,
          longitude: a.longitude,
        },
        distanceKm: distanceKm(r.shop, a),
        collectPaise: r.method === 'on_delivery' ? r.total : null,
        earningPaise: r.riderPay ?? deliveryEarningPaise,
        readySince: r.updatedAt.toISOString(),
      };
    });
  }

  /** A rider who just came online or finished a delivery is offered the order that has waited longest. */
  private async offerWaiting(partnerId: string): Promise<void> {
    const [oldest] = await this.db
      .select({ id: orders.id })
      .from(orders)
      .where(and(eq(orders.status, 'packed'), isNull(orders.deliveryPartnerId)))
      .orderBy(asc(orders.packedAt))
      .limit(1);
    if (oldest) this.notifications.offerJob(oldest.id, { only: partnerId });
  }

  /**
   * Runs every half minute (index.ts). Packed orders nobody took are offered to riders again and
   * again for a while (times in the settings), and handed to the admin after the search time in the settings.
   * Each update claims its rows, so several API processes never ring twice.
   */
  async sweep(): Promise<{ reoffered: number; escalated: number }> {
    const { riderSearchMinutes, offerRepeatMinutes, offerStopMinutes } = await this.settings.get();
    const waiting = and(eq(orders.status, 'packed'), isNull(orders.deliveryPartnerId));
    const escalated = await this.db
      .update(orders)
      .set({ noRiderAt: new Date() })
      .where(and(waiting, isNull(orders.noRiderAt), sql`${orders.packedAt} < now() - make_interval(mins => ${riderSearchMinutes}::int)`))
      .returning({ id: orders.id });
    const again = await this.db
      .update(orders)
      .set({ lastOfferedAt: new Date() })
      .where(
        and(
          waiting,
          sql`${orders.lastOfferedAt} < now() - make_interval(mins => ${offerRepeatMinutes}::int)`,
          sql`${orders.packedAt} > now() - make_interval(mins => ${offerStopMinutes}::int)`,
        ),
      )
      .returning({ id: orders.id });
    for (const o of again) this.notifications.offerJob(o.id);
    return { reoffered: again.length, escalated: escalated.length };
  }

  /**
   * A rider takes an open job. First come, first served: the conditional update lets exactly
   * one rider win, everyone else gets JOB_TAKEN.
   */
  async claim(partnerId: string, orderId: string): Promise<void> {
    const { maxActiveDeliveries } = await this.settings.get();
    await this.db.transaction(async (tx) => {
      const [rider] = await tx
        .select({ name: users.name, isAvailable: deliveryProfiles.isAvailable })
        .from(users)
        .innerJoin(deliveryProfiles, eq(deliveryProfiles.userId, users.id))
        .where(eq(users.id, partnerId))
        .for('update', { of: deliveryProfiles }); // two quick taps cannot pass the limit together
      if (!rider?.isAvailable) throw badRequest('PARTNER_UNAVAILABLE', 'Go online to take jobs');
      const active = await tx.$count(orders, activeJobsOf(partnerId));
      if (active >= maxActiveDeliveries) {
        throw conflict('TOO_MANY_JOBS', `Finish a delivery first. You can have ${maxActiveDeliveries} at a time`);
      }
      const taken = await tx
        .update(orders)
        .set({ status: 'assigned', deliveryPartnerId: partnerId, deliveryAcceptedAt: new Date(), deliveryOtpAttempts: 0 })
        .where(and(eq(orders.id, orderId), eq(orders.status, 'packed'), isNull(orders.deliveryPartnerId)))
        .returning({ id: orders.id });
      if (taken.length === 0) throw conflict('JOB_TAKEN', 'Another delivery partner has already taken this order');
      await tx.insert(orderEvents).values({ orderId, status: 'assigned', actorId: partnerId, note: `Taken by ${rider.name}` });
    });
    // The other riders' offers for this job disappear from their phones.
    this.notifications.jobGone(orderId, partnerId);
  }

  /**
   * The admin changes what a rider earns for an order nobody is delivering yet. Raising it on a
   * packed order offers the job to every available rider again, like a surge.
   */
  async setRiderPay(adminId: string, orderId: string, riderPayPaise: number, ip: string): Promise<void> {
    const raised = await this.db.transaction(async (tx) => {
      const [o] = await tx
        .select({ status: orders.status, partner: orders.deliveryPartnerId, pay: orders.deliveryEarningPaise })
        .from(orders)
        .where(eq(orders.id, orderId))
        .for('update');
      if (!o) throw notFound('ORDER_NOT_FOUND', 'Order not found');
      if (!['placed', 'forwarded', 'accepted', 'packed'].includes(o.status) || o.partner) {
        throw conflict('RIDER_ALREADY_CHOSEN', 'Rider pay can only change before a rider takes the order');
      }
      const before = o.pay ?? (await this.settings.get()).deliveryEarningPaise;
      await tx.update(orders).set({ deliveryEarningPaise: riderPayPaise }).where(eq(orders.id, orderId));
      await audit(tx, {
        actorId: adminId,
        action: 'order.rider_pay',
        entity: 'order',
        entityId: orderId,
        data: { from: before, to: riderPayPaise },
        ip,
      });
      return o.status === 'packed' && riderPayPaise > before;
    });
    if (raised) this.notifications.offerJob(orderId);
  }

  // ================================================================ assignment (admin)

  /** Assigns (or reassigns) a packed order. Returns the previous partner, if any, so they can be told. */
  async assign(adminId: string, orderId: string, partnerId: string, ip: string): Promise<void> {
    const result = await this.db.transaction(async (tx) => {
      const o = await this.lockOrder(tx, orderId);
      if (o.status !== 'packed' && o.status !== 'assigned') {
        throw conflict('INVALID_STATUS_TRANSITION', 'Only packed orders can be assigned for delivery');
      }
      const [partner] = await tx
        .select({ name: users.name, isAvailable: deliveryProfiles.isAvailable })
        .from(users)
        .innerJoin(deliveryProfiles, eq(deliveryProfiles.userId, users.id))
        .where(
          and(eq(users.id, partnerId), eq(users.role, 'delivery'), eq(users.status, 'approved'), isNull(users.deletedAt)),
        );
      if (!partner) throw badRequest('PARTNER_NOT_FOUND', 'Delivery partner not found');
      if (!partner.isAvailable) throw badRequest('PARTNER_UNAVAILABLE', 'This delivery partner is not available');
      if (o.deliveryPartnerId === partnerId) return { changed: false, previousPartnerId: null };

      await tx
        .update(orders)
        .set({ status: 'assigned', deliveryPartnerId: partnerId, deliveryAcceptedAt: null, deliveryOtpAttempts: 0 })
        .where(eq(orders.id, orderId));
      await tx
        .insert(orderEvents)
        .values({ orderId, status: 'assigned', actorId: adminId, note: `Assigned to ${partner.name}` });
      await audit(tx, {
        actorId: adminId,
        action: o.deliveryPartnerId ? 'order.reassign' : 'order.assign',
        entity: 'order',
        entityId: orderId,
        data: { partnerId, previousPartnerId: o.deliveryPartnerId },
        ip,
      });
      return { changed: true, previousPartnerId: o.deliveryPartnerId };
    });
    if (result.changed) {
      this.notifications.orderChanged(orderId, 'assigned', {
        ...(result.previousPartnerId ? { alsoNotify: [result.previousPartnerId] } : {}),
      });
      this.notifications.jobGone(orderId, partnerId);
    }
  }

  async resetOtpAttempts(adminId: string, orderId: string, ip: string): Promise<void> {
    await this.db.transaction(async (tx) => {
      await this.lockOrder(tx, orderId);
      await tx.update(orders).set({ deliveryOtpAttempts: 0 }).where(eq(orders.id, orderId));
      await audit(tx, { actorId: adminId, action: 'order.reset_delivery_otp', entity: 'order', entityId: orderId, ip });
    });
  }

  // ================================================================ the delivery partner's job

  async respond(partnerId: string, orderId: string, accept: boolean, reason: string | null): Promise<void> {
    await this.db.transaction(async (tx) => {
      const o = await this.lockOrder(tx, orderId, partnerId);
      if (o.status !== 'assigned' || (accept && o.deliveryAcceptedAt)) {
        throw conflict('INVALID_STATUS_TRANSITION', 'This delivery has already been responded to');
      }
      if (accept) {
        await tx.update(orders).set({ deliveryAcceptedAt: new Date() }).where(eq(orders.id, orderId));
        await tx
          .insert(orderEvents)
          .values({ orderId, status: 'assigned', actorId: partnerId, note: 'Accepted by delivery partner' });
      } else {
        // Back to the open jobs, offered to every available rider again.
        await tx.update(orders).set({ status: 'packed', deliveryPartnerId: null, lastOfferedAt: new Date() }).where(eq(orders.id, orderId));
        await tx.insert(orderEvents).values({
          orderId,
          status: 'packed',
          actorId: partnerId,
          note: `Declined by delivery partner${reason ? `: ${reason}` : ''}`,
        });
      }
    });
    if (!accept) this.notifications.offerJob(orderId, { except: partnerId });
  }

  async advance(partnerId: string, orderId: string, to: 'picked_up' | 'out_for_delivery'): Promise<void> {
    const from: Record<typeof to, OrderStatus> = { picked_up: 'assigned', out_for_delivery: 'picked_up' };
    await this.db.transaction(async (tx) => {
      const o = await this.lockOrder(tx, orderId, partnerId);
      if (o.status !== from[to]) {
        throw conflict('INVALID_STATUS_TRANSITION', `An order that is ${o.status.replace(/_/g, ' ')} cannot be changed this way`);
      }
      if (to === 'picked_up' && !o.deliveryAcceptedAt) {
        throw conflict('ACCEPT_FIRST', 'Accept the delivery before picking it up');
      }
      await tx.update(orders).set({ status: to }).where(eq(orders.id, orderId));
      await tx.insert(orderEvents).values({ orderId, status: to, actorId: partnerId });
    });
    this.notifications.orderChanged(orderId, to);
  }

  /**
   * The rider says they are almost there, so the retailer can get the code (and any payment)
   * ready. The update only succeeds once, so the retailer is told once, even after a double tap.
   */
  async arriving(partnerId: string, orderId: string): Promise<void> {
    const [o] = await this.db
      .update(orders)
      .set({ arrivingNotifiedAt: new Date() })
      .where(
        and(
          eq(orders.id, orderId),
          eq(orders.deliveryPartnerId, partnerId),
          eq(orders.status, 'out_for_delivery'),
          isNull(orders.arrivingNotifiedAt),
        ),
      )
      .returning({ retailerId: orders.retailerId, orderNumber: orders.orderNumber, method: orders.paymentMethod, total: orders.totalPaise });
    if (o) {
      // Never includes the code itself: notifications show on locked screens.
      const ready =
        o.method === 'on_delivery'
          ? `keep your delivery code and ${rupees(o.total)} ready.`
          : 'keep your delivery code ready. There is nothing to give the rider.';
      this.notifications.notifyUsers([o.retailerId], {
        title: 'Your order is almost there',
        body: `${o.orderNumber}. Please meet the delivery partner: ${ready}`,
        data: { type: 'order', orderId, status: 'out_for_delivery' },
      });
      return;
    }
    const [existing] = await this.db
      .select({ status: orders.status })
      .from(orders)
      .where(and(eq(orders.id, orderId), eq(orders.deliveryPartnerId, partnerId)));
    if (!existing) throw notFound('ORDER_NOT_FOUND', 'Order not found');
    if (existing.status !== 'out_for_delivery') throw conflict('INVALID_STATUS_TRANSITION', 'Start the delivery first');
  }

  /**
   * Handover: the retailer reads out the 4-digit code from their app. When the rider collects for the
   * shop, they must first confirm having the amount ([collected]).
   */
  async deliver(partnerId: string, orderId: string, code: string, collected: boolean): Promise<void> {
    const { deliveryCodeTries } = await this.settings.get();
    const outcome = await this.db.transaction(async (tx) => {
      const o = await this.lockOrder(tx, orderId, partnerId);
      if (o.status !== 'picked_up' && o.status !== 'out_for_delivery') {
        throw conflict('INVALID_STATUS_TRANSITION', 'Pick up the order before delivering it');
      }
      const collects = o.paymentMethod === 'on_delivery';
      if (collects && !collected) {
        throw conflict('COLLECT_FIRST', `Collect ${rupees(o.totalPaise)} from the retailer, then confirm it`);
      }
      if (o.deliveryOtpAttempts >= deliveryCodeTries) {
        throw tooManyRequests('DELIVERY_OTP_LOCKED', 'Too many wrong codes. Ask the admin to reset the code');
      }
      if (!checkDeliveryOtp(this.otpSecret, orderId, code)) {
        // Recorded (committed) even though the request fails.
        await tx
          .update(orders)
          .set({ deliveryOtpAttempts: sql`${orders.deliveryOtpAttempts} + 1` })
          .where(eq(orders.id, orderId));
        return { ok: false as const, left: deliveryCodeTries - o.deliveryOtpAttempts - 1 };
      }

      const now = new Date();
      const amountPaise = o.deliveryEarningPaise ?? (await this.settings.get()).deliveryEarningPaise;
      await tx.update(orders).set({ status: 'delivered', deliveredAt: now, ...(collects ? { collectedAt: now } : {}) }).where(eq(orders.id, orderId));
      await tx.insert(orderEvents).values({ orderId, status: 'delivered', actorId: partnerId });
      // A replacement order delivered = the faulty parts were swapped; its request is done.
      await tx.update(replacementRequests).set({ status: 'completed' }).where(eq(replacementRequests.replacementOrderId, orderId));
      await tx
        .insert(deliveryEarnings)
        .values({ deliveryPartnerId: partnerId, orderId, amountPaise })
        .onConflictDoNothing();
      return { ok: true as const };
    });
    if (!outcome.ok) {
      throw new AppError(400, 'DELIVERY_OTP_INVALID', `Wrong code. ${outcome.left} attempt(s) left`);
    }
    this.notifications.orderChanged(orderId, 'delivered');
    await this.offerWaiting(partnerId);
  }

  /** What riders collected for shops that the shops have not confirmed receiving. */
  async collections(partnerId: string): Promise<Collections> {
    const rows = await this.db
      .select({
        orderId: orders.id,
        orderNumber: orders.orderNumber,
        amountPaise: orders.totalPaise,
        collectedAt: orders.collectedAt,
        shop: { id: wholesalerProfiles.userId, name: wholesalerProfiles.businessName, city: wholesalerProfiles.city },
      })
      .from(orders)
      .innerJoin(wholesalerProfiles, eq(wholesalerProfiles.userId, orders.wholesalerId))
      .where(and(eq(orders.deliveryPartnerId, partnerId), isNotNull(orders.collectedAt), isNull(orders.settledAt)))
      .orderBy(asc(orders.collectedAt));
    return {
      totalPaise: rows.reduce((s, r) => s + r.amountPaise, 0),
      items: rows.map((r) => ({ ...r, collectedAt: (r.collectedAt as Date).toISOString() })),
    };
  }

  async earnings(partnerId: string): Promise<EarningsSummary> {
    const b = istBoundaries();
    const total = (since?: Date, unpaidOnly = false) =>
      this.db
        .select({ s: sum(deliveryEarnings.amountPaise), n: sql<number>`count(*)::int` })
        .from(deliveryEarnings)
        .where(
          and(
            eq(deliveryEarnings.deliveryPartnerId, partnerId),
            since ? gte(deliveryEarnings.createdAt, since) : undefined,
            unpaidOnly ? isNull(deliveryEarnings.paidOutAt) : undefined,
          ),
        )
        .then(([r]) => ({ paise: Number(r?.s ?? 0), count: r?.n ?? 0 }));

    const [today, week, month, all, unpaid, recent] = await Promise.all([
      total(b.today),
      total(b.week),
      total(b.month),
      total(),
      total(undefined, true),
      this.db
        .select({
          orderId: deliveryEarnings.orderId,
          orderNumber: orders.orderNumber,
          amountPaise: deliveryEarnings.amountPaise,
          deliveredAt: deliveryEarnings.createdAt,
          paidOutAt: deliveryEarnings.paidOutAt,
        })
        .from(deliveryEarnings)
        .innerJoin(orders, eq(orders.id, deliveryEarnings.orderId))
        .where(eq(deliveryEarnings.deliveryPartnerId, partnerId))
        .orderBy(desc(deliveryEarnings.createdAt))
        .limit(50),
    ]);
    return {
      todayPaise: today.paise,
      last7DaysPaise: week.paise,
      thisMonthPaise: month.paise,
      allTimePaise: all.paise,
      unpaidPaise: unpaid.paise,
      deliveredCount: all.count,
      recent: recent.map((r) => ({
        orderId: r.orderId,
        orderNumber: r.orderNumber,
        amountPaise: r.amountPaise,
        deliveredAt: r.deliveredAt.toISOString(),
        paidOut: r.paidOutAt !== null,
      })),
    };
  }

  /** Locks the order row. With `partnerId`, only that partner's order is found (others get 404). */
  private async lockOrder(tx: Tx, orderId: string, partnerId?: string) {
    const [o] = await tx
      .select({
        status: orders.status,
        deliveryPartnerId: orders.deliveryPartnerId,
        deliveryAcceptedAt: orders.deliveryAcceptedAt,
        deliveryOtpAttempts: orders.deliveryOtpAttempts,
        deliveryEarningPaise: orders.deliveryEarningPaise,
        paymentMethod: orders.paymentMethod,
        totalPaise: orders.totalPaise,
      })
      .from(orders)
      .where(and(eq(orders.id, orderId), partnerId ? eq(orders.deliveryPartnerId, partnerId) : undefined))
      .for('update');
    if (!o) throw notFound('ORDER_NOT_FOUND', 'Order not found');
    return o;
  }
}
