import type { FastifyPluginAsync } from 'fastify';
import { and, asc, desc, eq, inArray, notInArray, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import type { Database } from '../../db/index.js';
import {
  checkouts,
  orderEvents,
  orderItems,
  orders,
  productVariants,
  replacementRequests,
  retailerProfiles,
  wholesalerProfiles,
} from '../../db/schema.js';
import { audit } from '../../lib/audit.js';
import { ORDER_PREFIX } from '../../lib/brand.js';
import { isUniqueViolation } from '../../lib/db-errors.js';
import { badRequest, conflict, notFound } from '../../lib/errors.js';
import type { PresignedUpload, Storage } from '../../lib/storage.js';
import { istDate } from '../../lib/time.js';
import { parse } from '../../lib/validate.js';
import { currentUser, type Authenticate } from '../../plugins/auth.js';
import type { NotificationService } from '../notifications/notifications.service.js';
import type { SettingsService } from '../settings/settings.service.js';

type Status = (typeof replacementRequests.$inferSelect)['status'];
type Decider = 'wholesaler' | 'admin';

export interface ReplacementView {
  id: string;
  orderId: string;
  orderNumber: string;
  status: Status;
  reason: string;
  photoUrls: string[];
  items: { orderItemId: string; productName: string; variantName: string; qty: number }[];
  decisionNote: string | null;
  decidedAt: string | null;
  /** The free order that brings the new parts, once approved. */
  replacementOrder: { id: string; orderNumber: string; status: string } | null;
  retailer: { id: string; shopName: string };
  wholesaler: { id: string; businessName: string };
  createdAt: string;
}

const MAX_PHOTOS = 4;
const OPEN: Status[] = ['requested', 'approved'];

export const replacementBody = z.object({
  items: z
    .array(z.object({ orderItemId: z.string().uuid(), qty: z.number().int().min(1).max(10_000) }))
    .min(1)
    .max(50),
  reason: z.string().trim().min(5).max(500),
  photoKeys: z.array(z.string().max(200)).max(MAX_PHOTOS).default([]),
});
const decideBody = z.object({ note: z.string().trim().max(300).optional() });
const rejectBody = z.object({ note: z.string().trim().min(3).max(300) });
const uploadBody = z.object({ sizeBytes: z.number().int().min(1).max(2_000_000) });
const idParams = z.object({ id: z.string().uuid() });
const listQuery = z.object({ status: z.enum(['requested', 'approved', 'rejected', 'completed', 'cancelled']).optional() });

/**
 * Replacements of faulty parts after delivery. The retailer asks (within the window set by the
 * admin, with a reason and photos), the wholesaler approves or rejects, and an approval creates a
 * free replacement order that is packed and delivered like any other; the rider takes the faulty
 * parts back at the door. The admin sees every request and can decide in the shop's place.
 */
export class ReplacementsService {
  constructor(
    private readonly db: Database,
    private readonly settings: SettingsService,
    private readonly storage: Storage,
    private readonly notifications: NotificationService,
  ) {}

  // ---------------------------------------------------------------- reading

  /** The newest request on an order, for the order screens. */
  async forOrder(orderId: string): Promise<ReplacementView | null> {
    const [view] = await this.views(eq(replacementRequests.orderId, orderId), 1);
    return view ?? null;
  }

  async list(viewer: 'retailer' | Decider, userId: string, status?: Status): Promise<ReplacementView[]> {
    const scope =
      viewer === 'retailer'
        ? eq(replacementRequests.retailerId, userId)
        : viewer === 'wholesaler'
          ? eq(replacementRequests.wholesalerId, userId)
          : undefined;
    return this.views(and(scope, status ? eq(replacementRequests.status, status) : undefined), 200);
  }

  private async views(where: SQL | undefined, limit: number): Promise<ReplacementView[]> {
    const rows = await this.db
      .select({
        r: replacementRequests,
        orderNumber: orders.orderNumber,
        shopName: retailerProfiles.shopName,
        businessName: wholesalerProfiles.businessName,
      })
      .from(replacementRequests)
      .innerJoin(orders, eq(orders.id, replacementRequests.orderId))
      .innerJoin(retailerProfiles, eq(retailerProfiles.userId, replacementRequests.retailerId))
      .innerJoin(wholesalerProfiles, eq(wholesalerProfiles.userId, replacementRequests.wholesalerId))
      .where(where)
      .orderBy(desc(replacementRequests.createdAt))
      .limit(limit);
    if (rows.length === 0) return [];

    const itemIds = [...new Set(rows.flatMap((x) => x.r.items.map((i) => i.orderItemId)))];
    const newIds = rows.map((x) => x.r.replacementOrderId).filter((id): id is string => !!id);
    const [names, newOrders] = await Promise.all([
      this.db
        .select({ id: orderItems.id, productName: orderItems.productName, variantName: orderItems.variantName })
        .from(orderItems)
        .where(inArray(orderItems.id, itemIds)),
      newIds.length
        ? this.db.select({ id: orders.id, orderNumber: orders.orderNumber, status: orders.status }).from(orders).where(inArray(orders.id, newIds))
        : Promise.resolve([]),
    ]);
    const nameOf = new Map(names.map((n) => [n.id, n]));
    const newOf = new Map(newOrders.map((o) => [o.id, o]));

    return rows.map(({ r, orderNumber, shopName, businessName }) => ({
      id: r.id,
      orderId: r.orderId,
      orderNumber,
      status: r.status,
      reason: r.reason,
      photoUrls: r.photoKeys.map((k) => this.storage.publicUrl(k)),
      items: r.items.map((i) => ({
        orderItemId: i.orderItemId,
        productName: nameOf.get(i.orderItemId)?.productName ?? 'Item',
        variantName: nameOf.get(i.orderItemId)?.variantName ?? '',
        qty: i.qty,
      })),
      decisionNote: r.decisionNote,
      decidedAt: r.decidedAt?.toISOString() ?? null,
      replacementOrder: r.replacementOrderId ? (newOf.get(r.replacementOrderId) ?? null) : null,
      retailer: { id: r.retailerId, shopName },
      wholesaler: { id: r.wholesalerId, businessName },
      createdAt: r.createdAt.toISOString(),
    }));
  }

  /** Until when the retailer may still ask for a replacement of this order (null = not possible). */
  async replaceableUntil(o: { status: string; deliveredAt: Date | null; wholesalerId: string | null }, hasOpen: boolean): Promise<Date | null> {
    const { replacementWindowHours } = await this.settings.get();
    if (o.status !== 'delivered' || !o.deliveredAt || !o.wholesalerId || replacementWindowHours === 0 || hasOpen) return null;
    const until = new Date(o.deliveredAt.getTime() + replacementWindowHours * 3_600_000);
    return until > new Date() ? until : null;
  }

  // ---------------------------------------------------------------- retailer

  /** Step 1 of a photo: a short-lived URL the app PUTs the WebP file to. */
  async photoUploadUrl(retailerId: string, orderId: string, sizeBytes: number): Promise<{ objectKey: string; upload: PresignedUpload }> {
    await this.ownDelivered(retailerId, orderId);
    const objectKey = `replacements/${orderId}/${crypto.randomUUID()}.webp`;
    return { objectKey, upload: this.storage.presignUpload(objectKey, 'image/webp', sizeBytes) };
  }

  async request(retailerId: string, orderId: string, input: z.infer<typeof replacementBody>, ip: string): Promise<ReplacementView> {
    const o = await this.ownDelivered(retailerId, orderId);
    const [open] = await this.db
      .select({ id: replacementRequests.id })
      .from(replacementRequests)
      .where(and(eq(replacementRequests.orderId, orderId), inArray(replacementRequests.status, OPEN)));
    if (!(await this.replaceableUntil(o, !!open))) {
      throw conflict(
        open ? 'REPLACEMENT_OPEN' : 'REPLACEMENT_CLOSED',
        open ? 'You already asked for a replacement on this order' : 'The time to ask for a replacement on this order is over',
      );
    }

    // Pieces already replaced (or being replaced) cannot be asked for again.
    const items = await this.db.select({ id: orderItems.id, qty: orderItems.qty }).from(orderItems).where(eq(orderItems.orderId, orderId));
    const earlier = await this.db
      .select({ items: replacementRequests.items })
      .from(replacementRequests)
      .where(and(eq(replacementRequests.orderId, orderId), notInArray(replacementRequests.status, ['rejected', 'cancelled'])));
    const used = new Map<string, number>();
    for (const e of earlier) for (const i of e.items) used.set(i.orderItemId, (used.get(i.orderItemId) ?? 0) + i.qty);
    const seen = new Set<string>();
    for (const want of input.items) {
      const item = items.find((i) => i.id === want.orderItemId);
      if (!item || seen.has(want.orderItemId)) throw badRequest('INVALID_ITEM', 'Choose items from this order');
      seen.add(want.orderItemId);
      const left = item.qty - (used.get(item.id) ?? 0);
      if (want.qty > left) throw badRequest('TOO_MANY_PIECES', left > 0 ? `You can ask for at most ${left} of this item` : 'This item was already replaced');
    }

    const keyPattern = new RegExp(`^replacements/${orderId}/[0-9a-f-]{36}\\.webp$`);
    for (const key of input.photoKeys) {
      if (!keyPattern.test(key)) throw badRequest('INVALID_PHOTO', 'This photo does not belong to this order');
      if (!(await this.storage.head(key))) throw badRequest('PHOTO_NOT_UPLOADED', 'A photo did not finish uploading. Add it again');
    }

    try {
      await this.db.transaction(async (tx) => {
        const [row] = await tx
          .insert(replacementRequests)
          .values({
            orderId,
            retailerId,
            wholesalerId: o.wholesalerId as string,
            items: input.items,
            reason: input.reason,
            photoKeys: input.photoKeys,
          })
          .returning({ id: replacementRequests.id });
        const rid = (row as { id: string }).id;
        await audit(tx, { actorId: retailerId, action: 'replacement.request', entity: 'replacement', entityId: rid, data: { orderId }, ip });
        return rid;
      });
    } catch (err) {
      if (isUniqueViolation(err)) throw conflict('REPLACEMENT_OPEN', 'You already asked for a replacement on this order');
      throw err;
    }
    this.notifications.notifyUsers([o.wholesalerId as string], {
      title: 'Replacement requested',
      body: `${o.orderNumber}: ${input.reason.slice(0, 80)}`,
      data: { type: 'order', orderId, status: 'replacement', orderNumber: o.orderNumber },
    });
    return (await this.forOrder(orderId)) as ReplacementView;
  }

  /** The retailer withdraws a request the shop has not answered yet. */
  async withdraw(retailerId: string, id: string, ip: string): Promise<ReplacementView> {
    const [r] = await this.db
      .update(replacementRequests)
      .set({ status: 'cancelled' })
      .where(and(eq(replacementRequests.id, id), eq(replacementRequests.retailerId, retailerId), eq(replacementRequests.status, 'requested')))
      .returning({ orderId: replacementRequests.orderId });
    if (!r) throw conflict('REPLACEMENT_DECIDED', 'This request was already answered');
    await audit(this.db, { actorId: retailerId, action: 'replacement.withdraw', entity: 'replacement', entityId: id, ip });
    return (await this.forOrder(r.orderId)) as ReplacementView;
  }

  private async ownDelivered(retailerId: string, orderId: string) {
    const [o] = await this.db
      .select({ status: orders.status, deliveredAt: orders.deliveredAt, wholesalerId: orders.wholesalerId, orderNumber: orders.orderNumber })
      .from(orders)
      .where(and(eq(orders.id, orderId), eq(orders.retailerId, retailerId)));
    if (!o) throw notFound('ORDER_NOT_FOUND', 'Order not found');
    if (o.status !== 'delivered') throw conflict('NOT_DELIVERED', 'You can ask for a replacement after the order is delivered');
    return o;
  }

  // ---------------------------------------------------------------- shop (or admin) decides

  async decide(by: Decider, userId: string, id: string, approve: boolean, note: string | null, ip: string): Promise<ReplacementView> {
    const settings = await this.settings.get();
    const result = await this.db.transaction(async (tx) => {
      const [r] = await tx
        .select()
        .from(replacementRequests)
        .where(and(eq(replacementRequests.id, id), by === 'wholesaler' ? eq(replacementRequests.wholesalerId, userId) : undefined))
        .for('update');
      if (!r) throw notFound('REPLACEMENT_NOT_FOUND', 'Replacement request not found');
      if (r.status !== 'requested') throw conflict('REPLACEMENT_DECIDED', 'This request was already answered');

      let newOrderId: string | null = null;
      if (approve) {
        const [orig] = await tx.select().from(orders).where(eq(orders.id, r.orderId));
        if (!orig) throw notFound('ORDER_NOT_FOUND', 'Order not found');
        const lines = await tx.select().from(orderItems).where(inArray(orderItems.id, r.items.map((i) => i.orderItemId)));
        const want = r.items.map((i) => {
          const line = lines.find((l) => l.id === i.orderItemId);
          if (!line) throw new Error('replacement item vanished');
          return { line, qty: i.qty };
        });

        // The new parts come from the shop's stock; lock in a fixed order to avoid deadlocks.
        const variantIds = [...new Set(want.map((w) => w.line.variantId))].sort();
        const stock = await tx
          .select({ id: productVariants.id, stockQty: productVariants.stockQty })
          .from(productVariants)
          .where(inArray(productVariants.id, variantIds))
          .orderBy(asc(productVariants.id))
          .for('update');
        const need = new Map<string, number>();
        for (const w of want) need.set(w.line.variantId, (need.get(w.line.variantId) ?? 0) + w.qty);
        for (const [variantId, qty] of need) {
          const have = stock.find((s) => s.id === variantId)?.stockQty ?? 0;
          if (have < qty) {
            const name = want.find((w) => w.line.variantId === variantId)?.line.productName ?? 'an item';
            throw conflict('OUT_OF_STOCK', `Not enough stock of ${name} (${have} left). Add stock first, then approve`);
          }
        }

        const [checkout] = await tx
          .insert(checkouts)
          .values({
            retailerId: r.retailerId,
            idempotencyKey: `replacement-${r.id}`,
            status: 'placed',
            addressSnapshot: orig.addressSnapshot,
            subtotalPaise: 0,
            totalPaise: 0,
          })
          .returning({ id: checkouts.id });
        const [seq] = (await tx.execute<{ n: string }>(sql`SELECT nextval('order_number_seq') AS n`)).rows;
        const [created] = await tx
          .insert(orders)
          .values({
            orderNumber: `${ORDER_PREFIX}-${istDate(new Date()).replace(/-/g, '')}-${String(seq?.n).padStart(6, '0')}`,
            checkoutId: (checkout as { id: string }).id,
            retailerId: r.retailerId,
            wholesalerId: r.wholesalerId,
            // Approved by the shop, so it goes straight to packing.
            status: 'accepted',
            addressSnapshot: orig.addressSnapshot,
            subtotalPaise: 0,
            totalPaise: 0,
            commissionPaise: 0,
            paymentMethod: 'normal',
            deliveryEarningPaise: settings.deliveryEarningPaise,
            replacementForId: orig.id,
          })
          .returning({ id: orders.id });
        newOrderId = (created as { id: string }).id;
        await tx.insert(orderItems).values(
          want.map((w) => ({
            orderId: newOrderId as string,
            productId: w.line.productId,
            variantId: w.line.variantId,
            productName: w.line.productName,
            variantName: w.line.variantName,
            hsnCode: w.line.hsnCode,
            gstRateBps: w.line.gstRateBps,
            qty: w.qty,
            unitPricePaise: 0,
            lineTotalPaise: 0,
          })),
        );
        const note = `Replacement for ${orig.orderNumber}`;
        await tx.insert(orderEvents).values([
          { orderId: newOrderId, status: 'placed', actorId: r.retailerId, note },
          { orderId: newOrderId, status: 'accepted', actorId: userId, note },
        ]);
        for (const [variantId, qty] of need) {
          await tx.update(productVariants).set({ stockQty: sql`${productVariants.stockQty} - ${qty}` }).where(eq(productVariants.id, variantId));
        }
      }

      await tx
        .update(replacementRequests)
        .set({
          status: approve ? 'approved' : 'rejected',
          decisionNote: note,
          decidedBy: userId,
          decidedAt: new Date(),
          replacementOrderId: newOrderId,
        })
        .where(eq(replacementRequests.id, id));
      await audit(tx, {
        actorId: userId,
        action: approve ? 'replacement.approve' : 'replacement.reject',
        entity: 'replacement',
        entityId: id,
        data: { by, ...(note ? { note } : {}), ...(newOrderId ? { replacementOrderId: newOrderId } : {}) },
        ip,
      });
      return { orderId: r.orderId, retailerId: r.retailerId, wholesalerId: r.wholesalerId, newOrderId };
    });

    const view = (await this.forOrder(result.orderId)) as ReplacementView;
    this.notifications.notifyUsers([result.retailerId], {
      title: approve ? 'Replacement approved' : 'Replacement not approved',
      body: approve
        ? `New parts for ${view.orderNumber} are being packed. Keep the faulty parts ready for the rider`
        : `${view.orderNumber}: ${note ?? 'The shop could not approve this replacement'}`,
      data: { type: 'order', orderId: result.newOrderId ?? result.orderId, status: approve ? 'accepted' : 'replacement', orderNumber: view.orderNumber },
    });
    // The admin decided for the shop: tell the shop too.
    if (by === 'admin') {
      this.notifications.notifyUsers([result.wholesalerId], {
        title: approve ? 'Replacement approved by admin' : 'Replacement rejected by admin',
        body: approve ? `Pack the new parts for ${view.orderNumber}` : view.orderNumber,
        data: { type: 'order', orderId: result.newOrderId ?? result.orderId, status: 'replacement', orderNumber: view.orderNumber },
      });
    }
    return view;
  }
}

interface Deps {
  replacements: ReplacementsService;
  authenticate: Authenticate;
}

/** Mounted at /v1. */
export const replacementRoutes: FastifyPluginAsync<Deps> = async (app, { replacements, authenticate }) => {
  const id = (req: { params: unknown }) => parse(idParams, req.params).id;

  await app.register(async (r) => {
    r.addHook('preHandler', authenticate({ roles: ['retailer'] }));
    r.get('/retailer/replacements', async (req) => ({ items: await replacements.list('retailer', currentUser(req).id) }));
    r.post('/orders/:id/replacement/photo-url', async (req) =>
      replacements.photoUploadUrl(currentUser(req).id, id(req), parse(uploadBody, req.body).sizeBytes),
    );
    r.post('/orders/:id/replacement', async (req, reply) =>
      reply.status(201).send(await replacements.request(currentUser(req).id, id(req), parse(replacementBody, req.body), req.ip)),
    );
    r.post('/retailer/replacements/:id/withdraw', async (req) => replacements.withdraw(currentUser(req).id, id(req), req.ip));
  });

  await app.register(async (r) => {
    r.addHook('preHandler', authenticate({ roles: ['wholesaler'] }));
    r.get('/wholesaler/replacements', async (req) => ({
      items: await replacements.list('wholesaler', currentUser(req).id, parse(listQuery, req.query).status),
    }));
    r.post('/wholesaler/replacements/:id/approve', async (req) =>
      replacements.decide('wholesaler', currentUser(req).id, id(req), true, parse(decideBody, req.body ?? {}).note ?? null, req.ip),
    );
    r.post('/wholesaler/replacements/:id/reject', async (req) =>
      replacements.decide('wholesaler', currentUser(req).id, id(req), false, parse(rejectBody, req.body).note, req.ip),
    );
  });

  await app.register(async (r) => {
    r.addHook('preHandler', authenticate({ roles: ['admin'] }));
    r.get('/admin/replacements', async (req) => ({
      items: await replacements.list('admin', currentUser(req).id, parse(listQuery, req.query).status),
    }));
    r.post('/admin/replacements/:id/approve', async (req) =>
      replacements.decide('admin', currentUser(req).id, id(req), true, parse(decideBody, req.body ?? {}).note ?? null, req.ip),
    );
    r.post('/admin/replacements/:id/reject', async (req) =>
      replacements.decide('admin', currentUser(req).id, id(req), false, parse(rejectBody, req.body).note, req.ip),
    );
  });
};
