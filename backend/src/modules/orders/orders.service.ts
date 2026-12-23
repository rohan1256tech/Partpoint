import { and, asc, eq, inArray, notInArray, sql, type SQL } from 'drizzle-orm';
import type { z } from 'zod';
import type { Database } from '../../db/index.js';
import {
  cartItems,
  checkouts,
  couponRedemptions,
  coupons,
  orderEvents,
  orderItems,
  orders,
  productVariants,
  products,
  replacementRequests,
  retailerProfiles,
  users,
  wholesalerProfiles,
} from '../../db/schema.js';
import { audit } from '../../lib/audit.js';
import { istDate } from '../../lib/time.js';
import { decodeCursor, paginate } from '../../lib/cursor.js';
import { isUniqueViolation } from '../../lib/db-errors.js';
import { AppError, badRequest, conflict, forbidden, notFound } from '../../lib/errors.js';
import { distanceKm } from '../../lib/geo.js';
import { escapeLike } from '../../lib/like.js';
import { snapshotOf, type AddressesService, type AddressSnapshot } from '../addresses/addresses.js';
import type { PlatformSettings, SettingsService } from '../settings/settings.service.js';
import { loadVariantLines, type CartService } from './cart.service.js';
import type { CouponsService } from './coupons.service.js';
import type { listOrdersQuery, placeOrderBody } from './orders.schemas.js';
import { assignInvoice } from '../invoices/invoices.js';
import type { NotificationService } from '../notifications/notifications.service.js';
import { deliveryOtp } from './delivery-otp.js';
import type { Bill, PayLaterService } from '../paylater/paylater.js';
import { commissionFor } from './pricing.js';
import { ORDER_PREFIX } from '../../lib/brand.js';
import { estimateDelivery } from './eta.js';
import type { ReplacementsService, ReplacementView } from '../replacements/replacements.js';

type OrderRow = typeof orders.$inferSelect;
type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];
export type OrderStatus = OrderRow['status'];
export type PaymentMethod = OrderRow['paymentMethod'];
export type OrderViewer = 'retailer' | 'wholesaler' | 'admin' | 'delivery';

/** Statuses during which the delivery partner is actively handling the order. */
export const ACTIVE_DELIVERY: readonly OrderStatus[] = ['assigned', 'picked_up', 'out_for_delivery'];

export interface PlacedOrders {
  checkoutId: string;
  subtotalPaise: number;
  discountPaise: number;
  deliveryFeePaise: number;
  totalPaise: number;
  orders: { id: string; orderNumber: string; totalPaise: number }[];
}

/**
 * shop_waiting: the shop has not answered for a while. no_rider: packed, and no rider took it.
 * rider_waiting: the admin chose a rider who has not accepted.
 */
export type Attention = 'shop_waiting' | 'no_rider' | 'rider_waiting';
const attentionOf = (s: Pick<PlatformSettings, 'shopWaitMinutes' | 'riderWaitMinutes'>) => sql<Attention | null>`CASE
  WHEN ${orders.status} IN ('placed', 'forwarded') AND ${orders.createdAt} < now() - make_interval(mins => ${s.shopWaitMinutes}::int) THEN 'shop_waiting'
  WHEN ${orders.status} = 'packed' AND ${orders.noRiderAt} IS NOT NULL THEN 'no_rider'
  WHEN ${orders.status} = 'assigned' AND ${orders.deliveryAcceptedAt} IS NULL
    AND ${orders.updatedAt} < now() - make_interval(mins => ${s.riderWaitMinutes}::int) THEN 'rider_waiting'
END`;

export interface OrderSummary {
  id: string;
  orderNumber: string;
  status: OrderStatus;
  totalPaise: number;
  paymentMethod: PaymentMethod;
  itemCount: number;
  /** The shop it was bought from. Null only on old orders that never reached one. */
  wholesaler: { id: string; businessName: string } | null;
  retailer: { id: string; shopName: string };
  /** Who cancelled it; 'wholesaler' = the shop could not take the order. */
  cancelledBy: string | null;
  /** Admin only: why this order needs a person to step in. */
  attention: Attention | null;
  createdAt: string;
}

export interface OrderDetail extends OrderSummary {
  /** What is owed and by when. Retailer, wholesaler and admin; null for normal orders. */
  payLater: Pick<Bill, 'state' | 'dueDays' | 'dueAt' | 'paidPaise' | 'remainingPaise'> | null;
  subtotalPaise: number;
  discountPaise: number;
  deliveryFeePaise: number;
  /** What the wholesaler owes the platform on this order (excluding the delivery fee); wholesaler and admin only. */
  commissionPaise: number | null;
  /** What the rider has to collect from the retailer at the door, if anything. */
  collectPaise: number | null;
  /** When the rider took the amount, and when the wholesaler confirmed having it. */
  collectedAt: string | null;
  settledAt: string | null;
  /** When riders started being asked; admin and wholesaler. */
  packedAt: string | null;
  /** What the rider earns for delivering it; admin and delivery partner only. */
  riderPayPaise: number | null;
  /** Full for everyone dealing with the order; a rider sees only the area once it is finished. */
  address: AddressSnapshot | { city: string; state: string; pincode: string };
  items: {
    id: string;
    productId: string;
    variantId: string;
    productName: string;
    variantName: string;
    hsnCode: string | null;
    gstRateBps: number;
    qty: number;
    unitPricePaise: number;
    lineTotalPaise: number;
  }[];
  timeline: { status: OrderStatus; note: string | null; at: string }[];
  /** Other parts of the same checkout, when the admin split it. */
  siblings: { id: string; orderNumber: string; status: OrderStatus }[];
  cancelReason: string | null;
  deliveredAt: string | null;
  /** Name and phone are shared only while the delivery is active. */
  deliveryPartner: { id: string; name: string; phone: string | null } | null;
  deliveryAccepted: boolean;
  /** Out for delivery, and the rider said they are almost there. */
  arriving: boolean;
  /** Admin only: wrong delivery codes entered (locked at 5 until reset). */
  deliveryOtpAttempts: number | null;
  /** Retailer only, once the goods are on their way: read it out to the delivery partner. */
  deliveryOtp: string | null;
  /** The shop's address and phone. A rider sees it only while delivering. */
  pickup: {
    businessName: string;
    addressLine: string;
    city: string;
    state: string;
    pincode: string;
    latitude: number | null;
    longitude: number | null;
    phone: string | null;
  } | null;
  /** Shop to delivery address in a straight line, when both have a location. */
  distanceKm: number | null;
  /** When the order should arrive, while it is on its way (not shown to riders). */
  estimatedDeliveryAt: string | null;
  /** This is a free replacement for faulty parts of that earlier order. */
  replacementFor: { id: string; orderNumber: string } | null;
  /** The newest replacement request on this order, if any. */
  replacement: ReplacementView | null;
  /** Retailer only: they can ask for a replacement until then (null = not now). */
  replaceableUntil: string | null;
}

/** Who may move an order from which states. ('forwarded' exists only on old orders.) */
const TRANSITIONS = {
  accept: { by: ['wholesaler'], from: ['placed', 'forwarded'], to: 'accepted' },
  reject: { by: ['wholesaler'], from: ['placed', 'forwarded', 'accepted'], to: 'cancelled' },
  pack: { by: ['wholesaler'], from: ['accepted'], to: 'packed' },
  // The retailer can change their mind until the shop has packed the order.
  cancelByRetailer: { by: ['retailer'], from: ['placed', 'forwarded', 'accepted'], to: 'cancelled' },
  cancelByAdmin: { by: ['admin'], from: ['placed', 'forwarded', 'accepted', 'packed', 'assigned'], to: 'cancelled' },
} as const satisfies Record<string, { by: readonly OrderViewer[]; from: readonly OrderStatus[]; to: OrderStatus }>;
export type OrderAction = keyof typeof TRANSITIONS;

export class OrdersService {
  /** Set after construction (replacements create orders, so each needs the other). */
  replacements?: ReplacementsService;

  constructor(
    private readonly db: Database,
    private readonly cart: CartService,
    private readonly addresses: AddressesService,
    private readonly coupons: CouponsService,
    private readonly settings: SettingsService,
    private readonly otpSecret: string,
    private readonly notifications: NotificationService,
    private readonly payLater: PayLaterService,
  ) {}

  // ================================================================ placing

  /**
   * Turns one shop's part of the cart into an order that goes straight to that wholesaler, in a
   * single transaction. Its stock is taken now, so two retailers can never buy the same piece.
   * The same idempotency key always returns the same result, so app retries are safe.
   * Nothing is paid online: see paymentMethod for how it is settled.
   */
  async place(retailerId: string, input: z.infer<typeof placeOrderBody>): Promise<PlacedOrders> {
    const existing = await this.findPlaced(retailerId, input.idempotencyKey, input.paymentMethod);
    if (existing) return existing;

    const address = snapshotOf(await this.addresses.getOwn(retailerId, input.addressId));

    try {
      const checkoutId = await this.db.transaction(async (tx) => {
        const lines = await tx
          .select({ variantId: cartItems.variantId, shopId: products.wholesalerId })
          .from(cartItems)
          .innerJoin(productVariants, eq(productVariants.id, cartItems.variantId))
          .innerJoin(products, eq(products.id, productVariants.productId))
          .where(and(eq(cartItems.userId, retailerId), input.shopId ? eq(products.wholesalerId, input.shopId) : undefined));
        if (lines.length === 0) throw badRequest('CART_EMPTY', 'Your cart is empty');
        const shopId = lines[0]?.shopId;
        if (!shopId || lines.some((l) => l.shopId !== shopId)) {
          throw badRequest('CHOOSE_SHOP', 'Your cart has items from more than one shop. Order from one shop at a time');
        }

        // Lock in a fixed order so a concurrent product edit cannot change prices mid-checkout.
        const ids = lines.map((l) => l.variantId).sort();
        await tx
          .select({ id: productVariants.id })
          .from(productVariants)
          .where(inArray(productVariants.id, ids))
          .orderBy(asc(productVariants.id))
          .for('update');
        if (input.couponCode) {
          // Serialise use of the same coupon, so usage limits hold under concurrency.
          await tx
            .select({ id: coupons.id })
            .from(coupons)
            .where(eq(coupons.code, input.couponCode.trim().toUpperCase()))
            .for('update');
        }

        const cart = await this.cart.build(tx, retailerId, input.couponCode, shopId);
        if (input.couponCode && !cart.coupon) {
          throw badRequest('COUPON_INVALID', cart.couponError ?? 'This coupon is not valid');
        }
        if (!cart.canCheckout) {
          throw new AppError(409, 'CART_NEEDS_ATTENTION', 'Some items in your cart need attention', cart);
        }
        const variants = await loadVariantLines(tx, ids);
        const credit =
          input.paymentMethod === 'pay_later'
            ? await this.payLater.choose(tx, retailerId, shopId, cart.totalPaise, true)
            : null;
        if (credit && credit.dueDays !== input.payLaterDays) {
          throw conflict('PAY_LATER_CHANGED', `You now have ${credit.dueDays} days to settle. Check and place the order again`);
        }

        if (input.paymentMethod === 'on_delivery' && !cart.shops[0]?.onDelivery) {
          throw conflict('ON_DELIVERY_UNAVAILABLE', 'This shop is not set up for settling on delivery with you. Choose another way');
        }
        const settings = await this.settings.get();
        const [shop] = await tx
          .select({ bps: wholesalerProfiles.commissionBps })
          .from(wholesalerProfiles)
          .where(eq(wholesalerProfiles.userId, shopId));

        const [checkout] = await tx
          .insert(checkouts)
          .values({
            retailerId,
            idempotencyKey: input.idempotencyKey,
            status: 'placed',
            addressSnapshot: address,
            couponId: cart.coupon ? await this.couponId(tx, cart.coupon.code) : null,
            subtotalPaise: cart.subtotalPaise,
            discountPaise: cart.discountPaise,
            deliveryFeePaise: cart.deliveryFeePaise,
            totalPaise: cart.totalPaise,
          })
          .returning({ id: checkouts.id, couponId: checkouts.couponId });
        const { id, couponId } = checkout as { id: string; couponId: string | null };

        const [seq] = (await tx.execute<{ n: string }>(sql`SELECT nextval('order_number_seq') AS n`)).rows;
        const [order] = await tx
          .insert(orders)
          .values({
            orderNumber: `${ORDER_PREFIX}-${istDate(new Date()).replace(/-/g, '')}-${String(seq?.n).padStart(6, '0')}`,
            checkoutId: id,
            retailerId,
            wholesalerId: shopId,
            status: 'placed',
            deliveryEarningPaise: settings.deliveryEarningPaise,
            addressSnapshot: address,
            subtotalPaise: cart.subtotalPaise,
            discountPaise: cart.discountPaise,
            deliveryFeePaise: cart.deliveryFeePaise,
            totalPaise: cart.totalPaise,
            commissionPaise: commissionFor(cart, shop?.bps ?? settings.commissionBps),
            paymentMethod: input.paymentMethod,
            ...(credit ? { creditAccountId: credit.accountId, payLaterDays: credit.dueDays } : {}),
          })
          .returning({ id: orders.id });
        const orderId = (order as { id: string }).id;

        await tx.insert(orderItems).values(
          cart.lines.map((l) => {
            const v = variants.get(l.variantId);
            if (!v) throw new Error('variant vanished under lock');
            return {
              orderId,
              productId: l.productId,
              variantId: l.variantId,
              productName: l.productName,
              variantName: l.variantName,
              hsnCode: v.hsnCode,
              gstRateBps: v.gstRateBps,
              qty: l.qty,
              unitPricePaise: l.unitPricePaise,
              lineTotalPaise: l.lineTotalPaise,
            };
          }),
        );
        await tx.insert(orderEvents).values({ orderId, status: 'placed', actorId: retailerId });
        // The rows are locked and the cart was checked against them, so this cannot go below zero.
        for (const l of cart.lines) {
          await tx
            .update(productVariants)
            .set({ stockQty: sql`${productVariants.stockQty} - ${l.qty}` })
            .where(eq(productVariants.id, l.variantId));
        }

        if (couponId) await tx.insert(couponRedemptions).values({ couponId, userId: retailerId, checkoutId: id });
        await tx.delete(cartItems).where(and(eq(cartItems.userId, retailerId), inArray(cartItems.variantId, ids)));
        return id;
      });
      const placed = (await this.placedById(checkoutId)) as PlacedOrders;
      for (const o of placed.orders) this.notifications.orderChanged(o.id, 'placed');
      return placed;
    } catch (err) {
      // A concurrent retry with the same key won the race: return its result.
      if (isUniqueViolation(err)) {
        const winner = await this.findPlaced(retailerId, input.idempotencyKey, input.paymentMethod);
        if (winner) return winner;
      }
      throw err;
    }
  }

  private async couponId(tx: Pick<Database, 'select'>, code: string): Promise<string> {
    const [c] = await tx.select({ id: coupons.id }).from(coupons).where(eq(coupons.code, code));
    if (!c) throw new Error('coupon vanished');
    return c.id;
  }

  private async findPlaced(retailerId: string, key: string, method: PaymentMethod): Promise<PlacedOrders | null> {
    const [c] = await this.db
      .select({ id: checkouts.id })
      .from(checkouts)
      .where(and(eq(checkouts.retailerId, retailerId), eq(checkouts.idempotencyKey, key)));
    if (!c) return null;
    // The app may retry with another way of settling after losing the first reply. Saying so is
    // better than showing an order that is paid for differently from what was just chosen.
    const [placed] = await this.db.select({ method: orders.paymentMethod }).from(orders).where(eq(orders.checkoutId, c.id)).limit(1);
    if (placed && placed.method !== method) {
      throw conflict('ORDER_ALREADY_PLACED', 'This order was already placed. Check it in My orders');
    }
    return this.placedById(c.id);
  }

  private async placedById(checkoutId: string): Promise<PlacedOrders | null> {
    const [c] = await this.db.select().from(checkouts).where(eq(checkouts.id, checkoutId));
    if (!c) return null;
    const rows = await this.db
      .select({ id: orders.id, orderNumber: orders.orderNumber, totalPaise: orders.totalPaise })
      .from(orders)
      .where(eq(orders.checkoutId, checkoutId))
      .orderBy(asc(orders.orderNumber));
    return {
      checkoutId: c.id,
      subtotalPaise: c.subtotalPaise,
      discountPaise: c.discountPaise,
      deliveryFeePaise: c.deliveryFeePaise,
      totalPaise: c.totalPaise,
      orders: rows,
    };
  }

  // ================================================================ reading

  /** Each role sees only its own orders (admins see all). */
  private scope(viewer: OrderViewer, userId: string): SQL | undefined {
    if (viewer === 'retailer') return eq(orders.retailerId, userId);
    if (viewer === 'wholesaler') return eq(orders.wholesalerId, userId);
    if (viewer === 'delivery') return eq(orders.deliveryPartnerId, userId);
    return undefined;
  }

  async list(
    viewer: OrderViewer,
    userId: string,
    q: z.infer<typeof listOrdersQuery>,
  ): Promise<{ items: OrderSummary[]; nextCursor: string | null }> {
    const filters: (SQL | undefined)[] = [this.scope(viewer, userId)];
    if (q.status) filters.push(eq(orders.status, q.status));
    if (q.paymentMethod) filters.push(eq(orders.paymentMethod, q.paymentMethod));
    if (q.scope === 'open') filters.push(notInArray(orders.status, ['delivered', 'cancelled']));
    if (q.q) {
      const like = `%${escapeLike(q.q)}%`;
      filters.push(sql`(${orders.orderNumber} ILIKE ${like} OR ${retailerProfiles.shopName} ILIKE ${like}
        OR ${wholesalerProfiles.businessName} ILIKE ${like} OR EXISTS (SELECT 1 FROM order_items oi
          WHERE oi.order_id = ${orders.id} AND oi.product_name ILIKE ${like}))`);
    }
    if (q.scope === 'active') filters.push(inArray(orders.status, [...ACTIVE_DELIVERY]));
    if (q.scope === 'history') filters.push(inArray(orders.status, ['delivered', 'cancelled']));
    if (viewer === 'admin' && q.retailerId) filters.push(eq(orders.retailerId, q.retailerId));
    if (viewer === 'admin' && q.wholesalerId) filters.push(eq(orders.wholesalerId, q.wholesalerId));
    if (q.cursor) {
      const c = decodeCursor(q.cursor);
      filters.push(sql`(${orders.createdAt}, ${orders.id}) < (${c.createdAt.toISOString()}::timestamptz, ${c.id}::uuid)`);
    }
    const rows = await this.db
      .select({
        order: orders,
        businessName: wholesalerProfiles.businessName,
        shopName: retailerProfiles.shopName,
        itemCount: sql<number>`(SELECT count(*)::int FROM order_items oi WHERE oi.order_id = ${orders.id})`,
        supplyTotal: sql<string | null>`(SELECT sum(oi.supply_unit_price_paise * oi.qty) FROM order_items oi WHERE oi.order_id = ${orders.id})`,
        attention: attentionOf(await this.settings.get()),
      })
      .from(orders)
      .leftJoin(wholesalerProfiles, eq(wholesalerProfiles.userId, orders.wholesalerId))
      .innerJoin(retailerProfiles, eq(retailerProfiles.userId, orders.retailerId))
      .where(and(...filters))
      .orderBy(sql`${orders.createdAt} DESC, ${orders.id} DESC`)
      .limit(q.limit + 1);

    const mapped = rows.map((r) => ({
      id: r.order.id,
      createdAt: r.order.createdAt,
      summary: this.summary(viewer, r.order, r.businessName, r.shopName, r.itemCount, r.supplyTotal === null ? null : Number(r.supplyTotal), r.attention),
    }));
    const { page, nextCursor } = paginate(mapped, q.limit);
    return { items: page.map((p) => p.summary), nextCursor };
  }

  async get(viewer: OrderViewer, userId: string, orderId: string): Promise<OrderDetail> {
    const settings = await this.settings.get();
    const [row] = await this.db
      .select({ order: orders, businessName: wholesalerProfiles.businessName, shopName: retailerProfiles.shopName, attention: attentionOf(settings) })
      .from(orders)
      .leftJoin(wholesalerProfiles, eq(wholesalerProfiles.userId, orders.wholesalerId))
      .innerJoin(retailerProfiles, eq(retailerProfiles.userId, orders.retailerId))
      .where(and(eq(orders.id, orderId), this.scope(viewer, userId)));
    // Someone else's order looks exactly like a missing one.
    if (!row) throw notFound('ORDER_NOT_FOUND', 'Order not found');

    const o = row.order;
    const [items, events, siblings] = await Promise.all([
      this.db.select().from(orderItems).where(eq(orderItems.orderId, orderId)).orderBy(asc(orderItems.productName)),
      this.db.select().from(orderEvents).where(eq(orderEvents.orderId, orderId)).orderBy(asc(orderEvents.createdAt)),
      viewer === 'retailer' || viewer === 'admin'
        ? this.db
            .select({ id: orders.id, orderNumber: orders.orderNumber, status: orders.status })
            .from(orders)
            .where(and(eq(orders.checkoutId, o.checkoutId), sql`${orders.id} <> ${orderId}`))
            .orderBy(asc(orders.orderNumber))
        : Promise.resolve([]),
    ]);
    const address = o.addressSnapshot as AddressSnapshot;
    const active = ACTIVE_DELIVERY.includes(o.status);
    const area = { city: address.city, state: address.state, pincode: address.pincode };

    // DPDP: a delivery partner sees addresses and phones only during an active delivery. The shop and
    // the retailer deal with each other directly, so they see each other's contact details; on old
    // orders, made through the platform, they do not.
    const fullAddress = viewer === 'delivery' ? active : viewer !== 'wholesaler' || o.direct;
    const showPickup = o.wholesalerId !== null && (viewer === 'delivery' ? active : viewer !== 'retailer' || o.direct);
    const [partner] = o.deliveryPartnerId
      ? await this.db
          .select({ id: users.id, name: users.name, phone: users.phone })
          .from(users)
          .where(eq(users.id, o.deliveryPartnerId))
      : [];
    const [pickup] = showPickup
      ? await this.db
          .select({
            businessName: wholesalerProfiles.businessName,
            addressLine: wholesalerProfiles.addressLine,
            city: wholesalerProfiles.city,
            state: wholesalerProfiles.state,
            pincode: wholesalerProfiles.pincode,
            latitude: wholesalerProfiles.latitude,
            longitude: wholesalerProfiles.longitude,
            phone: users.phone,
          })
          .from(wholesalerProfiles)
          .innerJoin(users, eq(users.id, wholesalerProfiles.userId))
          .where(eq(wholesalerProfiles.userId, o.wholesalerId as string))
      : [];

    const bill = o.paymentMethod === 'pay_later' && viewer !== 'delivery' ? await this.payLater.bill(o.id) : null;
    const replacement = viewer === 'delivery' ? null : ((await this.replacements?.forOrder(o.id)) ?? null);

    const supplyTotal = items.every((i) => i.supplyUnitPricePaise !== null)
      ? items.reduce((s, i) => s + (i.supplyUnitPricePaise as number) * i.qty, 0)
      : null;
    // Old orders: the wholesaler was paid a supply price and sees only that.
    const asSupplier = viewer === 'wholesaler' && !o.direct;
    const riderPay =
      viewer === 'admin' || viewer === 'delivery'
        ? (o.deliveryEarningPaise ?? (await this.settings.get()).deliveryEarningPaise)
        : null;

    return {
      ...this.summary(
        viewer,
        o,
        row.businessName,
        row.shopName,
        items.length,
        supplyTotal,
        row.attention,
      ),
      payLater: bill
        ? { state: bill.state, dueDays: bill.dueDays, dueAt: bill.dueAt, paidPaise: bill.paidPaise, remainingPaise: bill.remainingPaise }
        : null,
      subtotalPaise: asSupplier ? (supplyTotal ?? 0) : o.subtotalPaise,
      discountPaise: asSupplier ? 0 : o.discountPaise,
      deliveryFeePaise: asSupplier ? 0 : o.deliveryFeePaise,
      riderPayPaise: riderPay,
      commissionPaise: viewer === 'admin' || (viewer === 'wholesaler' && o.direct) ? o.commissionPaise : null,
      collectPaise: o.paymentMethod === 'on_delivery' ? o.totalPaise : null,
      collectedAt: o.collectedAt?.toISOString() ?? null,
      settledAt: o.settledAt?.toISOString() ?? null,
      packedAt: viewer === 'admin' || viewer === 'wholesaler' ? (o.packedAt?.toISOString() ?? null) : null,
      address: fullAddress ? address : area,
      deliveryPartner: partner
        ? { id: partner.id, name: partner.name, phone: active || viewer === 'admin' ? partner.phone : null }
        : null,
      deliveryAccepted: o.deliveryAcceptedAt !== null,
      arriving: o.status === 'out_for_delivery' && o.arrivingNotifiedAt !== null,
      deliveryOtpAttempts: viewer === 'admin' ? o.deliveryOtpAttempts : null,
      deliveryOtp:
        viewer === 'retailer' && (o.status === 'picked_up' || o.status === 'out_for_delivery')
          ? deliveryOtp(this.otpSecret, o.id)
          : null,
      pickup: pickup ?? null,
      distanceKm: pickup && fullAddress ? distanceKm(pickup, address) : null,
      estimatedDeliveryAt:
        viewer === 'delivery'
          ? null
          : (estimateDelivery({
              status: o.status,
              createdAt: o.createdAt,
              reached: Object.fromEntries(events.map((e) => [e.status, e.createdAt])),
              arriving: o.status === 'out_for_delivery' && o.arrivingNotifiedAt !== null,
              distanceKm: pickup ? distanceKm(pickup, address) : null,
              packMinutes: settings.packMinutes,
              riderSpeedKmh: settings.riderSpeedKmh,
            })?.toISOString() ?? null),
      replacementFor: o.replacementForId
        ? ((await this.db.select({ id: orders.id, orderNumber: orders.orderNumber }).from(orders).where(eq(orders.id, o.replacementForId)))[0] ?? null)
        : null,
      replacement,
      replaceableUntil:
        viewer === 'retailer' && this.replacements
          ? ((await this.replacements.replaceableUntil(o, !!replacement && (replacement.status === 'requested' || replacement.status === 'approved')))?.toISOString() ?? null)
          : null,
      items: items.map((i) => ({
        id: i.id,
        productId: i.productId,
        variantId: i.variantId,
        productName: i.productName,
        variantName: i.variantName,
        hsnCode: i.hsnCode,
        gstRateBps: i.gstRateBps,
        qty: i.qty,
        unitPricePaise: asSupplier ? (i.supplyUnitPricePaise ?? 0) : i.unitPricePaise,
        lineTotalPaise: asSupplier ? (i.supplyUnitPricePaise ?? 0) * i.qty : i.lineTotalPaise,
      })),
      timeline: this.timeline(viewer, events),
      siblings,
      cancelReason: o.cancelReason,
      deliveredAt: o.deliveredAt?.toISOString() ?? null,
    };
  }

  /** Old orders were passed between wholesalers by the admin; only the admin sees those steps. */
  private timeline(viewer: OrderViewer, events: (typeof orderEvents.$inferSelect)[]): OrderDetail['timeline'] {
    const all = events.map((e) => ({ status: e.status, note: e.note, at: e.createdAt.toISOString() }));
    if (viewer === 'admin') return all;
    return all.filter((e, i) => e.status !== 'forwarded' && (e.status !== 'placed' || i === 0));
  }

  private summary(
    viewer: OrderViewer,
    o: OrderRow,
    businessName: string | null,
    shopName: string,
    itemCount: number,
    supplyTotalPaise: number | null,
    attention: Attention | null = null,
  ): OrderSummary {
    return {
      id: o.id,
      orderNumber: o.orderNumber,
      status: o.status,
      totalPaise: viewer === 'wholesaler' && !o.direct ? (supplyTotalPaise ?? 0) : o.totalPaise,
      paymentMethod: o.paymentMethod,
      itemCount,
      wholesaler:
        (viewer !== 'retailer' || o.direct) && o.wholesalerId ? { id: o.wholesalerId, businessName: businessName ?? '' } : null,
      retailer: { id: o.retailerId, shopName },
      cancelledBy: o.cancelledBy,
      attention: viewer === 'admin' ? attention : null,
      createdAt: o.createdAt.toISOString(),
    };
  }

  // ================================================================ admin: what needs a person

  async attention() {
    const attention = attentionOf(await this.settings.get());
    const [items, { rows }] = await Promise.all([
      this.db
        .select({
          id: orders.id,
          orderNumber: orders.orderNumber,
          kind: attention,
          retailer: retailerProfiles.shopName,
          wholesaler: wholesalerProfiles.businessName,
          createdAt: orders.createdAt,
          packedAt: orders.packedAt,
          updatedAt: orders.updatedAt,
        })
        .from(orders)
        .innerJoin(retailerProfiles, eq(retailerProfiles.userId, orders.retailerId))
        .leftJoin(wholesalerProfiles, eq(wholesalerProfiles.userId, orders.wholesalerId))
        .where(and(inArray(orders.status, ['placed', 'forwarded', 'packed', 'assigned']), sql`${attention} IS NOT NULL`))
        .orderBy(asc(orders.createdAt))
        .limit(100),
      this.db.execute<{ products: number; stock: number }>(sql`
        SELECT (SELECT count(*)::int FROM products WHERE status = 'pending') AS products,
               (SELECT count(*)::int FROM variant_changes WHERE status = 'pending') AS stock`),
    ]);
    return {
      orders: items.map((o) => ({
        id: o.id,
        orderNumber: o.orderNumber,
        kind: o.kind as Attention,
        retailer: o.retailer,
        wholesaler: o.wholesaler ?? '',
        since: (o.kind === 'shop_waiting' ? o.createdAt : o.kind === 'no_rider' ? (o.packedAt ?? o.updatedAt) : o.updatedAt).toISOString(),
      })),
      pendingProducts: rows[0]?.products ?? 0,
      pendingStockChanges: rows[0]?.stock ?? 0,
    };
  }

  // ================================================================ settling

  /**
   * The wholesaler confirms having the amount. When the rider collects it, that can only be after
   * the rider took it; settle-later orders are settled through their recorded payments instead.
   */
  async markSettled(wholesalerId: string, orderId: string, ip: string): Promise<OrderDetail> {
    await this.db.transaction(async (tx) => {
      const [o] = await tx
        .select({ status: orders.status, method: orders.paymentMethod, direct: orders.direct, collectedAt: orders.collectedAt, settledAt: orders.settledAt })
        .from(orders)
        .where(and(eq(orders.id, orderId), eq(orders.wholesalerId, wholesalerId)))
        .for('update');
      if (!o || !o.direct) throw notFound('ORDER_NOT_FOUND', 'Order not found');
      if (o.settledAt) return; // a second tap changes nothing
      if (o.method === 'pay_later') throw conflict('USE_SETTLE_LATER', 'Record what you received on the Settle Later screen');
      if (o.method === 'on_delivery' && !o.collectedAt) {
        throw conflict('NOT_COLLECTED', 'The rider has not collected this amount yet');
      }
      if (['placed', 'forwarded', 'cancelled'].includes(o.status)) {
        throw conflict('INVALID_STATUS_TRANSITION', 'Accept the order first');
      }
      await tx.update(orders).set({ settledAt: new Date() }).where(eq(orders.id, orderId));
      await audit(tx, { actorId: wholesalerId, action: 'order.settled', entity: 'order', entityId: orderId, data: { method: o.method }, ip });
    });
    return this.get('wholesaler', wholesalerId, orderId);
  }

  // ================================================================ status changes

  async transition(
    viewer: OrderViewer,
    userId: string,
    orderId: string,
    action: OrderAction,
    note: string | null,
    ip: string,
  ): Promise<OrderDetail> {
    const rule = TRANSITIONS[action];
    if (!(rule.by as readonly OrderViewer[]).includes(viewer)) {
      throw forbidden('FORBIDDEN', 'You cannot change this order this way');
    }

    const changed = await this.db.transaction(async (tx) => {
      const [o] = await tx
        .select({ status: orders.status, wholesalerId: orders.wholesalerId, checkoutId: orders.checkoutId, replacementForId: orders.replacementForId })
        .from(orders)
        .where(and(eq(orders.id, orderId), this.scope(viewer, userId)))
        .for('update');
      if (!o) throw notFound('ORDER_NOT_FOUND', 'Order not found');
      if (!(rule.from as readonly OrderStatus[]).includes(o.status)) {
        throw conflict('INVALID_STATUS_TRANSITION', `An order that is ${o.status.replace(/_/g, ' ')} cannot be changed this way`);
      }

      // A retailer cancels the whole checkout, never one part of a split order: the delivery fee
      // and coupon were worked out for all the parts together. If any part is already being
      // packed or delivered, nothing is cancelled.
      let targets = [{ id: orderId, status: o.status, wholesalerId: o.wholesalerId }];
      if (action === 'cancelByRetailer') {
        const parts = await tx
          .select({ id: orders.id, status: orders.status, wholesalerId: orders.wholesalerId })
          .from(orders)
          .where(eq(orders.checkoutId, o.checkoutId))
          .orderBy(asc(orders.id))
          .for('update');
        const live = parts.filter((p) => p.status !== 'cancelled');
        if (live.some((p) => !(rule.from as readonly OrderStatus[]).includes(p.status))) {
          throw conflict(
            'ORDER_PARTLY_PROCESSED',
            'Part of this order is already packed, so it cannot be cancelled now. Contact support for help',
          );
        }
        targets = live;
      }

      for (const t of targets) {
        await tx
          .update(orders)
          .set({
            status: rule.to,
            ...(rule.to === 'cancelled' ? { cancelReason: note, cancelledBy: viewer } : {}),
            ...(rule.to === 'packed' ? { packedAt: new Date(), lastOfferedAt: new Date() } : {}),
          })
          .where(eq(orders.id, t.id));
        await tx.insert(orderEvents).values({ orderId: t.id, status: rule.to, actorId: userId, note });
        // Packed = ready to dispatch: the GST invoice is issued now.
        if (rule.to === 'packed' && !o.replacementForId) await assignInvoice(tx, t.id);
        // A cancelled replacement order closes its request; the retailer can ask again.
        if (rule.to === 'cancelled' && o.replacementForId) {
          await tx.update(replacementRequests).set({ status: 'cancelled' }).where(eq(replacementRequests.replacementOrderId, t.id));
        }
        // Goods never left the wholesaler, so the stock goes back on sale.
        // Old orders that never reached a wholesaler had taken no stock.
        if (rule.to === 'cancelled' && t.wholesalerId) await this.restoreStock(tx, t.id);
        if (viewer === 'admin' || action === 'reject') {
          await audit(tx, {
            actorId: userId,
            action: `order.${action}`,
            entity: 'order',
            entityId: t.id,
            data: { from: t.status, ...(note ? { note } : {}) },
            ip,
          });
        }
      }
      return targets.map((t) => t.id);
    });
    for (const id of changed) {
      this.notifications.orderChanged(id, rule.to, action === 'reject' ? { rejected: true } : {});
      // A packed order may be on riders' screens as an open job.
      if (rule.to === 'cancelled') this.notifications.jobGone(id);
    }
    if (rule.to === 'packed') this.notifications.offerJob(orderId);
    return this.get(viewer, userId, orderId);
  }

  private async restoreStock(tx: Tx, orderId: string): Promise<void> {
    const items = await tx
      .select({ variantId: orderItems.variantId, qty: orderItems.qty })
      .from(orderItems)
      .where(eq(orderItems.orderId, orderId))
      .orderBy(asc(orderItems.variantId));
    for (const i of items) {
      await tx
        .update(productVariants)
        .set({ stockQty: sql`${productVariants.stockQty} + ${i.qty}` })
        .where(eq(productVariants.id, i.variantId));
    }
  }
}
