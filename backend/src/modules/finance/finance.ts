import { and, desc, eq, isNull, sql } from 'drizzle-orm';
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Database } from '../../db/index.js';
import { commissionReceipts, deliveryEarnings, wholesalerPayouts, wholesalerProfiles } from '../../db/schema.js';
import { audit } from '../../lib/audit.js';
import { badRequest, notFound } from '../../lib/errors.js';
import { points } from '../../lib/points.js';
import { parse } from '../../lib/validate.js';
import { currentUser, type Authenticate } from '../../plugins/auth.js';

/**
 * Who owes whom, settled outside the app.
 *
 * Direct orders: the wholesaler receives the whole amount from the retailer, and owes the platform
 * its commission plus the delivery fee (commissionDue). Orders from before that change were collected
 * by the platform, which owes the wholesaler the goods value minus its margin (balance).
 */
export interface WholesalerBalance {
  wholesalerId: string;
  businessName: string;
  deliveredOrders: number;
  goodsPaise: number;
  commissionPaise: number;
  owedPaise: number;
  paidPaise: number;
  balancePaise: number;
  /** Commission and delivery fees on delivered direct orders, what was received, and what is left. */
  commissionOwedPaise: number;
  commissionReceivedPaise: number;
  commissionDuePaise: number;
}

export const payoutBody = z.object({
  amountPaise: z.number().int().positive().max(10_000_000_000),
  /** Bank UTR / transaction reference. */
  reference: z.string().trim().min(4).max(60),
  note: z.string().trim().max(300).optional(),
  paidAt: z.coerce.date().optional(),
});

export class FinanceService {
  constructor(private readonly db: Database) {}

  async wholesalerBalances(
    onlyWholesalerId?: string,
    db: Pick<Database, 'execute'> = this.db,
  ): Promise<WholesalerBalance[]> {
    const { rows } = await db.execute<{
      wholesaler_id: string;
      business_name: string;
      delivered_orders: number;
      goods: string;
      commission: string;
      paid: string;
      dues: string;
      received: string;
    }>(sql`
      SELECT wp.user_id AS wholesaler_id, wp.business_name,
             COALESCE(o.n, 0)::int AS delivered_orders,
             COALESCE(o.goods, 0) AS goods,
             COALESCE(o.commission, 0) AS commission,
             COALESCE(o.dues, 0) AS dues,
             COALESCE((SELECT sum(c.amount_paise) FROM commission_receipts c WHERE c.wholesaler_id = wp.user_id), 0) AS received,
             COALESCE((SELECT sum(p.amount_paise) FROM wholesaler_payouts p WHERE p.wholesaler_id = wp.user_id), 0) AS paid
      FROM wholesaler_profiles wp
      LEFT JOIN (
        SELECT wholesaler_id, count(*) AS n,
               sum(subtotal_paise - discount_paise) FILTER (WHERE NOT direct) AS goods,
               sum(commission_paise) FILTER (WHERE NOT direct) AS commission,
               sum(commission_paise + delivery_fee_paise) FILTER (WHERE direct) AS dues
        FROM orders WHERE status = 'delivered' GROUP BY wholesaler_id
      ) o ON o.wholesaler_id = wp.user_id
      ${onlyWholesalerId ? sql`WHERE wp.user_id = ${onlyWholesalerId}` : sql``}
      ORDER BY wp.business_name`);
    return rows.map((r) => {
      const goods = Number(r.goods);
      const commission = Number(r.commission);
      const paid = Number(r.paid);
      return {
        wholesalerId: r.wholesaler_id,
        businessName: r.business_name,
        deliveredOrders: r.delivered_orders,
        goodsPaise: goods,
        commissionPaise: commission,
        owedPaise: goods - commission,
        paidPaise: paid,
        balancePaise: goods - commission - paid,
        commissionOwedPaise: Number(r.dues),
        commissionReceivedPaise: Number(r.received),
        commissionDuePaise: Number(r.dues) - Number(r.received),
      };
    });
  }

  async payouts(wholesalerId: string) {
    return this.db
      .select({
        id: wholesalerPayouts.id,
        amountPaise: wholesalerPayouts.amountPaise,
        reference: wholesalerPayouts.reference,
        note: wholesalerPayouts.note,
        paidAt: wholesalerPayouts.paidAt,
      })
      .from(wholesalerPayouts)
      .where(eq(wholesalerPayouts.wholesalerId, wholesalerId))
      .orderBy(desc(wholesalerPayouts.paidAt))
      .limit(100);
  }

  async recordPayout(adminId: string, wholesalerId: string, input: z.infer<typeof payoutBody>, ip: string) {
    return this.db.transaction(async (tx) => {
      // Serialise payouts per wholesaler so two admins cannot together pay more than is owed.
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`payout:${wholesalerId}`}))`);
      const [w] = await tx
        .select({ id: wholesalerProfiles.userId })
        .from(wholesalerProfiles)
        .where(eq(wholesalerProfiles.userId, wholesalerId));
      if (!w) throw notFound('WHOLESALER_NOT_FOUND', 'Wholesaler not found');

      const [balance] = await this.wholesalerBalances(wholesalerId, tx);
      if (!balance || input.amountPaise > balance.balancePaise) {
        throw badRequest(
          'PAYOUT_EXCEEDS_BALANCE',
          `The outstanding balance is ${points(balance?.balancePaise ?? 0)}`,
        );
      }
      const [payout] = await tx
        .insert(wholesalerPayouts)
        .values({
          wholesalerId,
          amountPaise: input.amountPaise,
          reference: input.reference,
          note: input.note ?? null,
          paidAt: input.paidAt ?? new Date(),
          createdBy: adminId,
        })
        .returning();
      await audit(tx, {
        actorId: adminId,
        action: 'payout.wholesaler',
        entity: 'wholesaler',
        entityId: wholesalerId,
        data: { amountPaise: input.amountPaise, reference: input.reference },
        ip,
      });
      return payout;
    });
  }

  async receipts(wholesalerId: string) {
    return this.db
      .select({
        id: commissionReceipts.id,
        amountPaise: commissionReceipts.amountPaise,
        reference: commissionReceipts.reference,
        note: commissionReceipts.note,
        receivedAt: commissionReceipts.receivedAt,
      })
      .from(commissionReceipts)
      .where(eq(commissionReceipts.wholesalerId, wholesalerId))
      .orderBy(desc(commissionReceipts.receivedAt))
      .limit(100);
  }

  /** The platform received commission from a wholesaler. */
  async recordReceipt(adminId: string, wholesalerId: string, input: z.infer<typeof payoutBody>, ip: string) {
    return this.db.transaction(async (tx) => {
      // Two admins recording the same transfer at once cannot together record more than is due.
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`commission:${wholesalerId}`}))`);
      const [balance] = await this.wholesalerBalances(wholesalerId, tx);
      if (!balance) throw notFound('WHOLESALER_NOT_FOUND', 'Wholesaler not found');
      if (input.amountPaise > balance.commissionDuePaise) {
        throw badRequest('RECEIPT_EXCEEDS_DUE', `Only ${points(Math.max(0, balance.commissionDuePaise))} are due`);
      }
      const [row] = await tx
        .insert(commissionReceipts)
        .values({
          wholesalerId,
          amountPaise: input.amountPaise,
          reference: input.reference,
          note: input.note ?? null,
          receivedAt: input.paidAt ?? new Date(),
          createdBy: adminId,
        })
        .returning();
      await audit(tx, {
        actorId: adminId,
        action: 'commission.receipt',
        entity: 'wholesaler',
        entityId: wholesalerId,
        data: { amountPaise: input.amountPaise, reference: input.reference },
        ip,
      });
      return row;
    });
  }

  /** Amounts riders collected for shops and have not handed over, per rider and shop. */
  async collections() {
    const { rows } = await this.db.execute<{
      partner_id: string;
      name: string;
      phone: string | null;
      wholesaler_id: string;
      business_name: string;
      amount: string;
      orders: number;
      oldest_ms: string;
    }>(sql`
      SELECT u.id AS partner_id, u.name, u.phone, o.wholesaler_id, wp.business_name,
             sum(o.total_paise) AS amount, count(*)::int AS orders, extract(epoch FROM min(o.collected_at)) * 1000 AS oldest_ms
      FROM orders o JOIN users u ON u.id = o.delivery_partner_id
      JOIN wholesaler_profiles wp ON wp.user_id = o.wholesaler_id
      WHERE o.collected_at IS NOT NULL AND o.settled_at IS NULL
      GROUP BY u.id, u.name, u.phone, o.wholesaler_id, wp.business_name
      ORDER BY min(o.collected_at)`);
    return rows.map((r) => ({
      partnerId: r.partner_id,
      name: r.name,
      phone: r.phone,
      shop: { id: r.wholesaler_id, name: r.business_name },
      amountPaise: Number(r.amount),
      orders: r.orders,
      oldestAt: new Date(Math.round(Number(r.oldest_ms))).toISOString(),
    }));
  }

  /** Delivered orders whose amount this wholesaler has not confirmed receiving. */
  async toReceive(wholesalerId: string) {
    const { rows } = await this.db.execute<{
      id: string;
      order_number: string;
      shop_name: string;
      method: string;
      total: string;
      delivered_ms: string;
      rider: string | null;
    }>(sql`
      SELECT o.id, o.order_number, rp.shop_name, o.payment_method AS method, o.total_paise AS total,
             extract(epoch FROM o.delivered_at) * 1000 AS delivered_ms, u.name AS rider
      FROM orders o JOIN retailer_profiles rp ON rp.user_id = o.retailer_id
      LEFT JOIN users u ON u.id = o.delivery_partner_id
      WHERE o.wholesaler_id = ${wholesalerId} AND o.direct AND o.status = 'delivered'
        AND o.settled_at IS NULL AND o.payment_method::text <> 'pay_later'
      ORDER BY o.delivered_at LIMIT 200`);
    return rows.map((r) => ({
      orderId: r.id,
      orderNumber: r.order_number,
      retailer: r.shop_name,
      /** Set when the rider has it; otherwise it comes straight from the retailer. */
      rider: r.method === 'on_delivery' ? r.rider : null,
      amountPaise: Number(r.total),
      deliveredAt: new Date(Math.round(Number(r.delivered_ms))).toISOString(),
    }));
  }

  async deliveryBalances() {
    const { rows } = await this.db.execute<{ partner_id: string; name: string; unpaid: string; deliveries: number }>(sql`
      SELECT u.id AS partner_id, u.name, sum(e.amount_paise) AS unpaid, count(*)::int AS deliveries
      FROM delivery_earnings e JOIN users u ON u.id = e.delivery_partner_id
      WHERE e.paid_out_at IS NULL
      GROUP BY u.id, u.name ORDER BY u.name`);
    return rows.map((r) => ({
      partnerId: r.partner_id,
      name: r.name,
      unpaidPaise: Number(r.unpaid),
      unpaidDeliveries: r.deliveries,
    }));
  }

  /** Marks every unpaid earning of the partner as paid out (one bank transfer). */
  async settleDelivery(adminId: string, partnerId: string, reference: string, ip: string) {
    return this.db.transaction(async (tx) => {
      const settled = await tx
        .update(deliveryEarnings)
        .set({ paidOutAt: new Date() })
        .where(and(eq(deliveryEarnings.deliveryPartnerId, partnerId), isNull(deliveryEarnings.paidOutAt)))
        .returning({ amountPaise: deliveryEarnings.amountPaise });
      if (settled.length === 0) throw badRequest('NOTHING_TO_SETTLE', 'Nothing is due to this rider');
      const amountPaise = settled.reduce((s, e) => s + e.amountPaise, 0);
      await audit(tx, {
        actorId: adminId,
        action: 'payout.delivery',
        entity: 'delivery_partner',
        entityId: partnerId,
        data: { amountPaise, deliveries: settled.length, reference },
        ip,
      });
      return { amountPaise, deliveries: settled.length };
    });
  }
}

// ---------------------------------------------------------------- routes

interface Deps {
  finance: FinanceService;
  authenticate: Authenticate;
}
const me = (req: FastifyRequest) => currentUser(req).id;
const idParams = z.object({ id: z.uuid() });

/** Mounted at /v1/admin/finance. */
export const adminFinanceRoutes: FastifyPluginAsync<Deps> = async (app, { finance, authenticate }) => {
  app.addHook('preHandler', authenticate({ roles: ['admin'] }));

  app.get('/wholesalers', async () => ({ items: await finance.wholesalerBalances() }));
  app.get('/wholesalers/:id/payouts', async (req) => ({ items: await finance.payouts(parse(idParams, req.params).id) }));
  app.post('/wholesalers/:id/payouts', async (req, reply) =>
    reply
      .status(201)
      .send(await finance.recordPayout(me(req), parse(idParams, req.params).id, parse(payoutBody, req.body), req.ip)),
  );

  app.get('/wholesalers/:id/receipts', async (req) => ({ items: await finance.receipts(parse(idParams, req.params).id) }));
  app.post('/wholesalers/:id/receipts', async (req, reply) =>
    reply
      .status(201)
      .send(await finance.recordReceipt(me(req), parse(idParams, req.params).id, parse(payoutBody, req.body), req.ip)),
  );
  app.get('/collections', async () => ({ items: await finance.collections() }));

  app.get('/delivery', async () => ({ items: await finance.deliveryBalances() }));
  app.post('/delivery/:id/settle', async (req) => {
    const { reference } = parse(z.object({ reference: z.string().trim().min(4).max(60) }), req.body);
    return finance.settleDelivery(me(req), parse(idParams, req.params).id, reference, req.ip);
  });
};

/** Mounted at /v1/wholesaler/finance. A wholesaler's own balance and payouts. */
export const wholesalerFinanceRoutes: FastifyPluginAsync<Deps> = async (app, { finance, authenticate }) => {
  app.addHook('preHandler', authenticate({ roles: ['wholesaler'] }));
  app.get('/', async (req) => {
    const [b] = await finance.wholesalerBalances(me(req));
    // A wholesaler sees what they are owed for their goods, not the old platform margin.
    const balance = b ? { ...b, goodsPaise: b.owedPaise, commissionPaise: 0 } : null;
    return {
      balance,
      payouts: await finance.payouts(me(req)),
      receipts: await finance.receipts(me(req)),
      toReceive: await finance.toReceive(me(req)),
    };
  });
};
