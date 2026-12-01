/**
 * Pay later. The admin links a retailer to a wholesaler with a credit limit and days to pay.
 * The retailer owes Sakshay Connect (never the wholesaler, whose name stays hidden from them).
 *
 * Nothing stores a balance: what is owed is always the pay-later orders that were not cancelled,
 * minus the payments that were not voided. Credit is used from the moment an order is placed.
 * A bill is due `payLaterDays` after delivery.
 */
import { and, asc, eq, isNull, sql, type SQL } from 'drizzle-orm';
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Database } from '../../db/index.js';
import { creditAccounts, creditPayments, orders, users } from '../../db/schema.js';
import { audit } from '../../lib/audit.js';
import { isUniqueViolation } from '../../lib/db-errors.js';
import { badRequest, conflict, notFound } from '../../lib/errors.js';
import { parse } from '../../lib/validate.js';
import { currentUser, type Authenticate } from '../../plugins/auth.js';
import type { CartService } from '../orders/cart.service.js';

type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];
type Db = Database | Tx;

export type BillState = 'not_due' | 'due' | 'overdue' | 'paid' | 'cancelled';

export interface Bill {
  orderId: string;
  orderNumber: string;
  orderStatus: string;
  retailer: { id: string; shopName: string };
  /** Never shown to the retailer. */
  wholesaler: { id: string; businessName: string } | null;
  totalPaise: number;
  paidPaise: number;
  remainingPaise: number;
  dueDays: number;
  /** Null until delivery. */
  dueAt: string | null;
  state: BillState;
  createdAt: string;
}

export interface CreditAccount {
  id: string;
  retailer: { id: string; shopName: string };
  wholesaler: { id: string; businessName: string };
  creditLimitPaise: number;
  dueDays: number;
  isActive: boolean;
  usedPaise: number;
  availablePaise: number;
  overduePaise: number;
}

const MAX_BILLS = 500;

/** Pay-later orders with what was paid, as `b`. The one definition of owed, due and overdue. */
const BILLS = sql`(
  SELECT o.id, o.order_number, o.status::text AS status, o.retailer_id, o.wholesaler_id, o.credit_account_id,
         o.total_paise, o.pay_later_days, o.created_at,
         o.delivered_at + make_interval(days => o.pay_later_days) AS due_at,
         COALESCE(p.paid, 0) AS paid,
         CASE WHEN o.status = 'cancelled' THEN 0 ELSE o.total_paise - COALESCE(p.paid, 0) END AS remaining,
         CASE WHEN o.status = 'cancelled' THEN 'cancelled'
              WHEN o.status <> 'delivered' THEN 'not_due'
              WHEN o.total_paise - COALESCE(p.paid, 0) <= 0 THEN 'paid'
              WHEN o.delivered_at + make_interval(days => o.pay_later_days) < now() THEN 'overdue'
              ELSE 'due' END AS state
  FROM orders o
  LEFT JOIN LATERAL (
    SELECT sum(cp.amount_paise) AS paid FROM credit_payments cp WHERE cp.order_id = o.id AND cp.voided_at IS NULL
  ) p ON true
  WHERE o.payment_method = 'pay_later'
)`;

interface BillRow extends Record<string, unknown> {
  id: string;
  order_number: string;
  status: string;
  retailer_id: string;
  shop_name: string;
  wholesaler_id: string | null;
  business_name: string | null;
  total_paise: string;
  paid: string;
  remaining: string;
  pay_later_days: number;
  due_ms: string | null;
  created_ms: string;
  state: BillState;
}

/** What a retailer still owes across all accounts (used before deleting an account). */
export async function retailerOwes(db: Pick<Database, 'execute'>, retailerId: string): Promise<number> {
  const { rows } = await db.execute<{ owed: string }>(
    sql`SELECT COALESCE(sum(b.remaining), 0) AS owed FROM ${BILLS} b WHERE b.retailer_id = ${retailerId}`,
  );
  return Number(rows[0]?.owed ?? 0);
}

export class PayLaterService {
  constructor(private readonly db: Database) {}

  // ---------------------------------------------------------------- reading

  async bills(where: SQL, showWholesaler: boolean, db: Db = this.db): Promise<{ items: Bill[]; hasMore: boolean }> {
    const { rows } = await db.execute<BillRow>(sql`
      SELECT b.id, b.order_number, b.status, b.retailer_id, rp.shop_name, b.wholesaler_id, wp.business_name,
             b.total_paise, b.paid, b.remaining, b.pay_later_days, b.state,
             extract(epoch FROM b.due_at) * 1000 AS due_ms, extract(epoch FROM b.created_at) * 1000 AS created_ms
      FROM ${BILLS} b
      JOIN retailer_profiles rp ON rp.user_id = b.retailer_id
      LEFT JOIN wholesaler_profiles wp ON wp.user_id = b.wholesaler_id
      WHERE ${where}
      ORDER BY CASE b.state WHEN 'overdue' THEN 0 WHEN 'due' THEN 1 WHEN 'not_due' THEN 2 ELSE 3 END,
               b.due_at NULLS LAST, b.created_at DESC
      LIMIT ${MAX_BILLS + 1}`);
    const iso = (ms: string) => new Date(Math.round(Number(ms))).toISOString();
    const items = rows.slice(0, MAX_BILLS).map((r) => ({
      orderId: r.id,
      orderNumber: r.order_number,
      orderStatus: r.status,
      retailer: { id: r.retailer_id, shopName: r.shop_name },
      wholesaler: showWholesaler && r.wholesaler_id ? { id: r.wholesaler_id, businessName: r.business_name ?? '' } : null,
      totalPaise: Number(r.total_paise),
      paidPaise: Number(r.paid),
      remainingPaise: Number(r.remaining),
      dueDays: r.pay_later_days,
      dueAt: r.due_ms === null ? null : iso(r.due_ms),
      state: r.state,
      createdAt: iso(r.created_ms),
    }));
    return { items, hasMore: rows.length > MAX_BILLS };
  }

  async bill(orderId: string): Promise<Bill | null> {
    return (await this.bills(sql`b.id = ${orderId}`, true)).items[0] ?? null;
  }

  async totals(where: SQL): Promise<{ owedPaise: number; duePaise: number; overduePaise: number }> {
    const { rows } = await this.db.execute<{ owed: string; due: string; overdue: string }>(sql`
      SELECT COALESCE(sum(b.remaining), 0) AS owed,
             COALESCE(sum(b.remaining) FILTER (WHERE b.state = 'due'), 0) AS due,
             COALESCE(sum(b.remaining) FILTER (WHERE b.state = 'overdue'), 0) AS overdue
      FROM ${BILLS} b WHERE ${where}`);
    const t = rows[0];
    return { owedPaise: Number(t?.owed ?? 0), duePaise: Number(t?.due ?? 0), overduePaise: Number(t?.overdue ?? 0) };
  }

  async accounts(where: SQL = sql`true`, db: Db = this.db): Promise<CreditAccount[]> {
    const { rows } = await db.execute<Record<string, string> & { due_days: number; is_active: boolean }>(sql`
      SELECT a.id, a.retailer_id, rp.shop_name, a.wholesaler_id, wp.business_name, a.credit_limit_paise, a.due_days,
             a.is_active, COALESCE(t.used, 0) AS used, COALESCE(t.overdue, 0) AS overdue
      FROM credit_accounts a
      JOIN retailer_profiles rp ON rp.user_id = a.retailer_id
      JOIN wholesaler_profiles wp ON wp.user_id = a.wholesaler_id
      LEFT JOIN (
        SELECT b.credit_account_id, sum(b.remaining) AS used, sum(b.remaining) FILTER (WHERE b.state = 'overdue') AS overdue
        FROM ${BILLS} b GROUP BY b.credit_account_id
      ) t ON t.credit_account_id = a.id
      WHERE ${where}
      ORDER BY rp.shop_name, wp.business_name`);
    return rows.map((r) => {
      const limit = Number(r.credit_limit_paise);
      const used = Number(r.used);
      return {
        id: r.id as string,
        retailer: { id: r.retailer_id as string, shopName: r.shop_name as string },
        wholesaler: { id: r.wholesaler_id as string, businessName: r.business_name as string },
        creditLimitPaise: limit,
        dueDays: r.due_days,
        isActive: r.is_active,
        usedPaise: used,
        availablePaise: Math.max(0, limit - used),
        overduePaise: Number(r.overdue),
      };
    });
  }

  // ---------------------------------------------------------------- ordering

  /**
   * Picks the account for a pay-later order: an active link to an approved wholesaler that stocks
   * every item and has enough credit left; the one with the most credit left wins. With [lock],
   * the retailer's accounts stay locked until the transaction ends, so parallel orders cannot
   * together pass a limit.
   */
  async choose(
    db: Db,
    retailerId: string,
    lines: { variantId: string; qty: number }[],
    totalPaise: number,
    lock: boolean,
  ): Promise<{ accountId: string; dueDays: number }> {
    if (lock) {
      await db
        .select({ id: creditAccounts.id })
        .from(creditAccounts)
        .where(eq(creditAccounts.retailerId, retailerId))
        .orderBy(asc(creditAccounts.id))
        .for('update');
    }
    const accounts = await this.accounts(
      sql`a.retailer_id = ${retailerId} AND a.is_active AND EXISTS (
        SELECT 1 FROM users wu WHERE wu.id = a.wholesaler_id AND wu.status = 'approved' AND wu.deleted_at IS NULL)`,
      db,
    );
    if (accounts.length === 0) throw conflict('PAY_LATER_UNAVAILABLE', 'Pay Later is not set up for your shop yet');
    const { rows } = await db.execute<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM ${BILLS} b WHERE b.retailer_id = ${retailerId} AND b.state = 'overdue'`,
    );
    if ((rows[0]?.n ?? 0) > 0) throw conflict('PAY_LATER_OVERDUE', 'Pay your overdue bills to use Pay Later again');

    const withCredit = accounts.filter((a) => a.availablePaise >= totalPaise);
    if (withCredit.length === 0) throw conflict('PAY_LATER_LIMIT', 'This order is more than your remaining Pay Later credit');
    withCredit.sort((a, b) => b.availablePaise - a.availablePaise || a.id.localeCompare(b.id));
    for (const a of withCredit) {
      if (await this.stocksAll(db, a.wholesaler.id, lines)) return { accountId: a.id, dueDays: a.dueDays };
    }
    throw conflict('PAY_LATER_ITEMS', 'Some items in your cart cannot be bought with Pay Later');
  }

  private async stocksAll(db: Db, wholesalerId: string, lines: { variantId: string; qty: number }[]): Promise<boolean> {
    for (const l of lines) {
      const { rows } = await db.execute(sql`
        SELECT 1 FROM supplier_offers so
        WHERE so.wholesaler_id = ${wholesalerId} AND so.variant_id = ${l.variantId} AND so.is_active AND so.stock_qty >= ${l.qty}`);
      if (rows.length === 0) return false;
    }
    return lines.length > 0;
  }

  /**
   * The account to use when a pay-later order is sent to [wholesalerId]. It must be linked to the
   * retailer. Moving the order to another account needs enough credit there; staying on the same
   * one does not, because the order already counts towards it.
   */
  async accountForForward(
    tx: Tx,
    o: { retailerId: string; creditAccountId: string | null; totalPaise: number },
    wholesalerId: string,
  ): Promise<string> {
    const [link] = await tx
      .select()
      .from(creditAccounts)
      .where(and(eq(creditAccounts.retailerId, o.retailerId), eq(creditAccounts.wholesalerId, wholesalerId)))
      .for('update');
    if (!link?.isActive) {
      throw conflict('PAY_LATER_NOT_LINKED', 'This is a Pay Later order. Choose a wholesaler this retailer has an active account with');
    }
    if (link.id !== o.creditAccountId) {
      const [a] = await this.accounts(sql`a.id = ${link.id}`, tx);
      if (!a || a.availablePaise < o.totalPaise) {
        throw conflict('PAY_LATER_LIMIT', 'The retailer does not have enough credit left with this wholesaler');
      }
    }
    return link.id;
  }

  // ---------------------------------------------------------------- admin

  async createAccount(adminId: string, input: z.infer<typeof createAccountBody>, ip: string): Promise<CreditAccount> {
    try {
      const id = await this.db.transaction(async (tx) => {
        for (const [userId, role] of [[input.retailerId, 'retailer'], [input.wholesalerId, 'wholesaler']] as const) {
          const [u] = await tx
            .select({ id: users.id })
            .from(users)
            .where(and(eq(users.id, userId), eq(users.role, role), eq(users.status, 'approved'), isNull(users.deletedAt)));
          if (!u) throw badRequest('INVALID_USER', `Choose an approved ${role}`);
        }
        const [row] = await tx.insert(creditAccounts).values(input).returning({ id: creditAccounts.id });
        const accountId = (row as { id: string }).id;
        await audit(tx, { actorId: adminId, action: 'pay_later.account_create', entity: 'credit_account', entityId: accountId, data: input, ip });
        return accountId;
      });
      return this.account(id);
    } catch (err) {
      if (isUniqueViolation(err)) throw conflict('ACCOUNT_EXISTS', 'This retailer already has an account with this wholesaler');
      throw err;
    }
  }

  /** Lowering a limit or switching an account off never changes bills that already exist. */
  async updateAccount(adminId: string, id: string, input: z.infer<typeof updateAccountBody>, ip: string): Promise<CreditAccount> {
    await this.db.transaction(async (tx) => {
      const [before] = await tx.select().from(creditAccounts).where(eq(creditAccounts.id, id)).for('update');
      if (!before) throw notFound('ACCOUNT_NOT_FOUND', 'Pay Later account not found');
      await tx.update(creditAccounts).set(input).where(eq(creditAccounts.id, id));
      await audit(tx, {
        actorId: adminId,
        action: 'pay_later.account_update',
        entity: 'credit_account',
        entityId: id,
        data: { from: { creditLimitPaise: before.creditLimitPaise, dueDays: before.dueDays, isActive: before.isActive }, to: input },
        ip,
      });
    });
    return this.account(id);
  }

  private async account(id: string): Promise<CreditAccount> {
    const [a] = await this.accounts(sql`a.id = ${id}`);
    if (!a) throw notFound('ACCOUNT_NOT_FOUND', 'Pay Later account not found');
    return a;
  }

  async payments(orderId: string) {
    const rows = await this.db
      .select()
      .from(creditPayments)
      .where(eq(creditPayments.orderId, orderId))
      .orderBy(asc(creditPayments.paidAt), asc(creditPayments.createdAt));
    return rows.map((p) => ({
      id: p.id,
      amountPaise: p.amountPaise,
      method: p.method,
      reference: p.reference,
      paidAt: p.paidAt.toISOString(),
      voidedAt: p.voidedAt?.toISOString() ?? null,
      voidReason: p.voidReason,
    }));
  }

  /** The order row lock makes parallel payments wait for each other, so a bill is never overpaid. */
  async recordPayment(adminId: string, orderId: string, input: z.infer<typeof paymentBody>, ip: string): Promise<Bill> {
    await this.db.transaction(async (tx) => {
      const [o] = await tx
        .select({ id: orders.id, status: orders.status, method: orders.paymentMethod })
        .from(orders)
        .where(eq(orders.id, orderId))
        .for('update');
      if (!o || o.method !== 'pay_later') throw notFound('BILL_NOT_FOUND', 'Pay Later bill not found');

      // A double click or a retry must not record the money twice.
      const [same] = await tx.select().from(creditPayments).where(eq(creditPayments.idempotencyKey, input.idempotencyKey));
      if (same) {
        if (same.orderId === orderId && same.amountPaise === input.amountPaise) return;
        throw conflict('IDEMPOTENCY_KEY_REUSED', 'This payment was already used for something else. Refresh and try again');
      }
      if (o.status !== 'delivered') throw conflict('NOT_DELIVERED', 'Record payments once the order is delivered');
      const bill = (await this.bills(sql`b.id = ${orderId}`, true, tx)).items[0];
      if (!bill || input.amountPaise > bill.remainingPaise) {
        throw conflict('OVERPAYMENT', 'The amount is more than what is left to pay');
      }
      const [row] = await tx
        .insert(creditPayments)
        .values({
          orderId,
          amountPaise: input.amountPaise,
          method: input.method,
          reference: input.reference ?? null,
          paidAt: input.paidAt ?? new Date(),
          idempotencyKey: input.idempotencyKey,
          recordedBy: adminId,
        })
        .returning({ id: creditPayments.id });
      await audit(tx, {
        actorId: adminId,
        action: 'pay_later.payment',
        entity: 'order',
        entityId: orderId,
        data: { paymentId: row?.id, amountPaise: input.amountPaise, method: input.method },
        ip,
      });
    });
    return (await this.bill(orderId)) as Bill;
  }

  /** Payments are never edited or deleted: a mistake is voided, with a reason, and stays visible. */
  async voidPayment(adminId: string, paymentId: string, reason: string, ip: string): Promise<Bill> {
    const orderId = await this.db.transaction(async (tx) => {
      const [p] = await tx
        .update(creditPayments)
        .set({ voidedAt: new Date(), voidedBy: adminId, voidReason: reason })
        .where(and(eq(creditPayments.id, paymentId), isNull(creditPayments.voidedAt)))
        .returning({ orderId: creditPayments.orderId, amountPaise: creditPayments.amountPaise });
      if (!p) throw conflict('PAYMENT_NOT_ACTIVE', 'This payment does not exist or is already cancelled');
      await audit(tx, {
        actorId: adminId,
        action: 'pay_later.payment_void',
        entity: 'order',
        entityId: p.orderId,
        data: { paymentId, amountPaise: p.amountPaise, reason },
        ip,
      });
      return p.orderId;
    });
    return (await this.bill(orderId)) as Bill;
  }

  /** With the retailer's agreement, when no linked wholesaler can supply the order. */
  async switchToNormal(adminId: string, orderId: string, reason: string, ip: string): Promise<{ ok: true }> {
    await this.db.transaction(async (tx) => {
      const [o] = await tx
        .select({ status: orders.status, method: orders.paymentMethod })
        .from(orders)
        .where(eq(orders.id, orderId))
        .for('update');
      if (!o || o.method !== 'pay_later') throw notFound('BILL_NOT_FOUND', 'Pay Later bill not found');
      if (o.status !== 'placed') throw conflict('INVALID_STATUS_TRANSITION', 'Only an order waiting for a wholesaler can be changed');
      await tx.update(orders).set({ paymentMethod: 'normal', creditAccountId: null, payLaterDays: null }).where(eq(orders.id, orderId));
      await audit(tx, { actorId: adminId, action: 'pay_later.switch_to_normal', entity: 'order', entityId: orderId, data: { reason }, ip });
    });
    return { ok: true };
  }
}

// ---------------------------------------------------------------- routes

const MAX_PAISE = 1_000_000_000; // 1 crore rupees
const idParams = z.object({ id: z.uuid() });
const createAccountBody = z.object({
  retailerId: z.uuid(),
  wholesalerId: z.uuid(),
  creditLimitPaise: z.number().int().min(100).max(MAX_PAISE),
  dueDays: z.number().int().min(1).max(365),
});
const updateAccountBody = z
  .object({
    creditLimitPaise: z.number().int().min(0).max(MAX_PAISE).optional(),
    dueDays: z.number().int().min(1).max(365).optional(),
    isActive: z.boolean().optional(),
  })
  .refine((b) => Object.values(b).some((v) => v !== undefined), 'Nothing to change');
const paymentBody = z.object({
  amountPaise: z.number().int().min(1).max(MAX_PAISE),
  method: z.enum(['cash', 'upi', 'bank_transfer', 'cheque', 'other']),
  reference: z.string().trim().min(1).max(100).optional(),
  paidAt: z.coerce
    .date()
    .refine((d) => d.getTime() <= Date.now() + 5 * 60_000, 'The payment date cannot be in the future')
    .optional(),
  idempotencyKey: z.string().trim().min(8).max(100),
});
const reasonBody = z.object({ reason: z.string().trim().min(1).max(500) });
const stateQuery = z.object({
  state: z.enum(['open', 'overdue', 'paid', 'all']).default('open'),
  accountId: z.uuid().optional(),
});
const stateFilter = (state: z.infer<typeof stateQuery>['state']) =>
  ({
    open: sql`b.state IN ('not_due', 'due', 'overdue')`,
    overdue: sql`b.state = 'overdue'`,
    paid: sql`b.state = 'paid'`,
    all: sql`true`,
  })[state];

interface Deps {
  payLater: PayLaterService;
  authenticate: Authenticate;
}
const me = (req: FastifyRequest) => currentUser(req).id;

/** Mounted at /v1/admin/pay-later. */
export const adminPayLaterRoutes: FastifyPluginAsync<Deps> = async (app, { payLater, authenticate }) => {
  app.addHook('preHandler', authenticate({ roles: ['admin'] }));
  const id = (req: FastifyRequest) => parse(idParams, req.params).id;

  app.get('/accounts', async () => ({ items: await payLater.accounts(), totals: await payLater.totals(sql`true`) }));
  app.post('/accounts', async (req, reply) =>
    reply.status(201).send(await payLater.createAccount(me(req), parse(createAccountBody, req.body), req.ip)),
  );
  app.patch('/accounts/:id', async (req) => payLater.updateAccount(me(req), id(req), parse(updateAccountBody, req.body), req.ip));

  app.get('/bills', async (req) => {
    const q = parse(stateQuery, req.query);
    return payLater.bills(sql`${stateFilter(q.state)} ${q.accountId ? sql`AND b.credit_account_id = ${q.accountId}` : sql``}`, true);
  });
  app.get('/bills/:id/payments', async (req) => ({ items: await payLater.payments(id(req)) }));
  app.post('/bills/:id/payments', async (req, reply) =>
    reply.status(201).send(await payLater.recordPayment(me(req), id(req), parse(paymentBody, req.body), req.ip)),
  );
  app.post('/bills/:id/switch-to-normal', async (req) =>
    payLater.switchToNormal(me(req), id(req), parse(reasonBody, req.body).reason, req.ip),
  );
  app.post('/payments/:id/void', async (req) => payLater.voidPayment(me(req), id(req), parse(reasonBody, req.body).reason, req.ip));
};

/** Mounted at /v1/wholesaler/pay-later. Only the wholesaler's own orders; payments are read-only. */
export const wholesalerPayLaterRoutes: FastifyPluginAsync<Deps> = async (app, { payLater, authenticate }) => {
  app.addHook('preHandler', authenticate({ roles: ['wholesaler'] }));
  app.get('/', async (req) => {
    const mine = sql`b.wholesaler_id = ${me(req)}`;
    const q = parse(stateQuery, req.query);
    return { totals: await payLater.totals(mine), ...(await payLater.bills(sql`${mine} AND ${stateFilter(q.state)}`, false)) };
  });
};

/** Mounted at /v1/pay-later. The retailer's own credit; no wholesaler names. */
export const retailerPayLaterRoutes: FastifyPluginAsync<Deps & { cart: CartService; db: Database }> = async (
  app,
  { payLater, cart, db, authenticate },
) => {
  app.addHook('preHandler', authenticate({ roles: ['retailer'] }));

  app.get('/', async (req) => {
    const mine = sql`b.retailer_id = ${me(req)}`;
    const active = (await payLater.accounts(sql`a.retailer_id = ${me(req)}`)).filter((a) => a.isActive);
    return {
      enabled: active.length > 0,
      // One order must fit in one account, so this is the largest order possible, not a sum.
      largestOrderPaise: Math.max(0, ...active.map((a) => a.availablePaise)),
      totals: await payLater.totals(mine),
      ...(await payLater.bills(sql`${mine} AND b.state <> 'cancelled'`, false)),
    };
  });

  /** Can the current cart be bought with Pay Later? Uses the same rules as placing the order. */
  app.get('/quote', async (req) => {
    const { couponCode } = parse(z.object({ couponCode: z.string().trim().min(1).max(40).optional() }), req.query);
    const c = await cart.build(db, me(req), couponCode);
    try {
      const { dueDays } = await payLater.choose(db, me(req), c.lines, c.totalPaise, false);
      return { allowed: true, dueDays, reason: null };
    } catch (err) {
      const e = err as { code?: string; message: string };
      if (!e.code?.startsWith('PAY_LATER_')) throw err;
      return { allowed: false, dueDays: null, reason: e.message };
    }
  });
};
