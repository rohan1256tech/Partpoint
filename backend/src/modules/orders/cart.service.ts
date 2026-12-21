import { and, asc, eq, sql } from 'drizzle-orm';
import type { Database } from '../../db/index.js';
import { cartItems, creditAccounts } from '../../db/schema.js';
import { badRequest, notFound } from '../../lib/errors.js';
import type { Storage } from '../../lib/storage.js';
import { unitPriceFor, type Slab } from '../catalog/pricing.js';
import { publicProductFilters, publicProductJoins } from '../catalog/visibility.js';
import type { SettingsService } from '../settings/settings.service.js';
import type { CouponsService } from './coupons.service.js';
import { orderTotals } from './pricing.js';

export const MAX_CART_LINES = 100;
export const MAX_LINE_QTY = 100_000;

type Executor = Pick<Database, 'execute'>;

/** Everything needed to price and order one variant, read in one query. */
export interface VariantLine {
  variantId: string;
  variantName: string;
  mrpPaise: number;
  pricePaise: number;
  /** Whose shop it is in. */
  shopId: string | null;
  shopName: string;
  /** Pieces that can be ordered now. */
  stockQty: number;
  minOrderQty: number;
  slabs: Slab[];
  productId: string;
  productName: string;
  hsnCode: string | null;
  gstRateBps: number;
  thumbKey: string | null;
  /** Buyer-visible product and active variant. */
  available: boolean;
}

export type LineIssue = 'UNAVAILABLE' | 'BELOW_MIN_QTY' | 'OUT_OF_STOCK';

export interface CartLine {
  shopId: string | null;
  shopName: string;
  variantId: string;
  productId: string;
  productName: string;
  variantName: string;
  thumbnailUrl: string | null;
  qty: number;
  unitPricePaise: number;
  mrpPaise: number;
  lineTotalPaise: number;
  minOrderQty: number;
  stockQty: number;
  issue: LineIssue | null;
}

/** The part of the cart that belongs to one wholesaler's shop. Each shop is ordered from separately. */
export interface CartShop {
  id: string;
  name: string;
  itemCount: number;
  subtotalPaise: number;
  /** Below the smallest order value, which applies to each shop. */
  belowMinOrder: boolean;
  canCheckout: boolean;
  /** The rider may collect the amount: the admin paired this retailer with the shop. */
  onDelivery: boolean;
}

/** The whole cart, or only one shop's part of it when asked for with a shop id. */
export interface Cart {
  lines: CartLine[];
  shops: CartShop[];
  itemCount: number;
  subtotalPaise: number;
  discountPaise: number;
  deliveryFeePaise: number;
  totalPaise: number;
  coupon: { code: string; discountPaise: number } | null;
  couponError: string | null;
  minOrderPaise: number;
  /** Some shop's part is below the smallest order value. */
  belowMinOrder: boolean;
  /** One shop, and every line of it can be ordered as it is. */
  canCheckout: boolean;
}

/** Loads variants with product, availability and visibility. Unknown ids are simply absent. */
export async function loadVariantLines(db: Executor, variantIds: readonly string[]): Promise<Map<string, VariantLine>> {
  if (variantIds.length === 0) return new Map();
  const ids = sql.join(
    variantIds.map((id) => sql`${id}::uuid`),
    sql`, `,
  );
  const { rows } = await db.execute<{
    variant_id: string;
    variant_name: string;
    mrp_paise: string;
    price_paise: string;
    stock_qty: string;
    min_order_qty: number;
    shop_id: string | null;
    shop_name: string | null;
    slabs: Slab[];
    product_id: string;
    product_name: string;
    hsn_code: string | null;
    gst_rate_bps: number;
    thumb_key: string | null;
    available: boolean;
  }>(sql`
    SELECT v.id AS variant_id, v.name AS variant_name, v.mrp_paise, v.price_paise,
           v.stock_qty, v.min_order_qty, p.wholesaler_id AS shop_id,
           (SELECT w.business_name FROM wholesaler_profiles w WHERE w.user_id = p.wholesaler_id) AS shop_name,
           COALESCE((SELECT json_agg(json_build_object('minQty', s.min_qty, 'pricePaise', s.price_paise))
                     FROM price_slabs s WHERE s.variant_id = v.id), '[]'::json) AS slabs,
           p.id AS product_id, p.name AS product_name, p.hsn_code, p.gst_rate_bps,
           (SELECT i.object_key FROM product_images i WHERE i.product_id = p.id
             ORDER BY i.sort_order, i.created_at LIMIT 1) AS thumb_key,
           (v.is_active AND ${sql.join(publicProductFilters(), sql` AND `)}) AS available
    FROM product_variants v
    JOIN products p ON p.id = v.product_id
    ${publicProductJoins}
    WHERE v.id IN (${ids})`);

  return new Map(
    rows.map((r) => [
      r.variant_id,
      {
        variantId: r.variant_id,
        variantName: r.variant_name,
        mrpPaise: Number(r.mrp_paise),
        pricePaise: Number(r.price_paise),
        shopId: r.shop_id,
        shopName: r.shop_name ?? '',
        stockQty: Number(r.stock_qty),
        minOrderQty: r.min_order_qty,
        slabs: r.slabs.map((s) => ({ minQty: Number(s.minQty), pricePaise: Number(s.pricePaise) })),
        productId: r.product_id,
        productName: r.product_name,
        hsnCode: r.hsn_code,
        gstRateBps: r.gst_rate_bps,
        thumbKey: r.thumb_key,
        available: r.available,
      },
    ]),
  );
}

export class CartService {
  constructor(
    private readonly db: Database,
    private readonly storage: Storage,
    private readonly settings: SettingsService,
    private readonly coupons: CouponsService,
  ) {}

  async get(retailerId: string, couponCode?: string, shopId?: string): Promise<Cart> {
    return this.build(this.db, retailerId, couponCode, shopId);
  }

  async setQty(retailerId: string, variantId: string, qty: number): Promise<Cart> {
    const line = (await loadVariantLines(this.db, [variantId])).get(variantId);
    if (!line?.available) throw notFound('PRODUCT_NOT_FOUND', 'This item is not available');
    if (qty < line.minOrderQty) {
      throw badRequest('BELOW_MIN_QTY', `Minimum order quantity is ${line.minOrderQty}`);
    }
    if (qty > line.stockQty) throw badRequest('OUT_OF_STOCK', `Only ${line.stockQty} in stock`);

    const existing = await this.db.$count(cartItems, eq(cartItems.userId, retailerId));
    const [already] = await this.db
      .select({ v: cartItems.variantId })
      .from(cartItems)
      .where(and(eq(cartItems.userId, retailerId), eq(cartItems.variantId, variantId)));
    if (!already && existing >= MAX_CART_LINES) {
      throw badRequest('CART_FULL', `A cart can hold up to ${MAX_CART_LINES} different items`);
    }
    await this.db
      .insert(cartItems)
      .values({ userId: retailerId, variantId, qty })
      .onConflictDoUpdate({ target: [cartItems.userId, cartItems.variantId], set: { qty } });
    return this.get(retailerId);
  }

  async remove(retailerId: string, variantId: string): Promise<Cart> {
    await this.db.delete(cartItems).where(and(eq(cartItems.userId, retailerId), eq(cartItems.variantId, variantId)));
    return this.get(retailerId);
  }

  async clear(retailerId: string): Promise<void> {
    await this.db.delete(cartItems).where(eq(cartItems.userId, retailerId));
  }

  private async onDeliveryShops(db: Pick<Database, 'select'>, retailerId: string): Promise<Set<string>> {
    const rows = await db
      .select({ id: creditAccounts.wholesalerId })
      .from(creditAccounts)
      .where(and(eq(creditAccounts.retailerId, retailerId), eq(creditAccounts.isActive, true), eq(creditAccounts.onDelivery, true)));
    return new Set(rows.map((r) => r.id));
  }

  /**
   * Prices the cart. Order placement calls this inside its transaction (after locking the
   * variants), so the cart the retailer sees and the order use exactly the same rules.
   */
  async build(
    db: Pick<Database, 'select' | 'execute'>,
    retailerId: string,
    couponCode?: string,
    shopId?: string,
  ): Promise<Cart> {
    const items = await db
      .select({ variantId: cartItems.variantId, qty: cartItems.qty })
      .from(cartItems)
      .where(eq(cartItems.userId, retailerId))
      .orderBy(asc(cartItems.updatedAt));
    const variants = await loadVariantLines(
      db,
      items.map((i) => i.variantId),
    );
    const settings = await this.settings.get();

    const lines: CartLine[] = [];
    for (const item of items) {
      const v = variants.get(item.variantId);
      if (!v) continue; // variant deleted; cascades remove it shortly
      if (shopId && v.shopId !== shopId) continue;
      const unit = unitPriceFor(v, item.qty);
      const issue: LineIssue | null = !v.available
        ? 'UNAVAILABLE'
        : item.qty < v.minOrderQty
          ? 'BELOW_MIN_QTY'
          : item.qty > v.stockQty
            ? 'OUT_OF_STOCK'
            : null;
      lines.push({
        shopId: v.shopId,
        shopName: v.shopName,
        variantId: v.variantId,
        productId: v.productId,
        productName: v.productName,
        variantName: v.variantName,
        thumbnailUrl: v.thumbKey ? this.storage.publicUrl(v.thumbKey) : null,
        qty: item.qty,
        unitPricePaise: unit,
        mrpPaise: v.mrpPaise,
        lineTotalPaise: unit * item.qty,
        minOrderQty: v.minOrderQty,
        stockQty: v.stockQty,
        issue,
      });
    }

    const onDelivery = await this.onDeliveryShops(db, retailerId);
    const shops: CartShop[] = [...new Set(lines.map((l) => l.shopId))]
      .filter((id): id is string => id !== null)
      .map((id) => {
        const own = lines.filter((l) => l.shopId === id);
        // Only orderable lines count.
        const subtotal = own.filter((l) => !l.issue).reduce((sum, l) => sum + l.lineTotalPaise, 0);
        const below = subtotal < settings.minOrderPaise;
        return {
          id,
          name: own[0]?.shopName ?? '',
          itemCount: own.length,
          subtotalPaise: subtotal,
          belowMinOrder: subtotal > 0 && below,
          canCheckout: own.every((l) => !l.issue) && !below,
          onDelivery: onDelivery.has(id),
        };
      });
    const subtotalPaise = shops.reduce((sum, s) => sum + s.subtotalPaise, 0);

    let coupon: Cart['coupon'] = null;
    let couponError: string | null = null;
    if (couponCode && shops.length > 1) {
      couponError = 'Open one shop\'s order to use a coupon';
    } else if (couponCode) {
      const result = await this.coupons.evaluate(db, couponCode, retailerId, subtotalPaise);
      if (result.ok) coupon = { code: result.code, discountPaise: result.discountPaise };
      else couponError = result.error;
    }

    const totals = orderTotals(subtotalPaise, coupon?.discountPaise ?? 0, settings.deliveryFeePaise * shops.filter((s) => s.subtotalPaise > 0).length);
    return {
      lines,
      shops,
      itemCount: lines.length,
      subtotalPaise,
      discountPaise: totals.discountPaise,
      deliveryFeePaise: totals.deliveryFeePaise,
      totalPaise: totals.totalPaise,
      coupon,
      couponError,
      minOrderPaise: settings.minOrderPaise,
      belowMinOrder: shops.some((s) => s.belowMinOrder),
      canCheckout: shops.length === 1 && lines.every((l) => !l.issue) && !!shops[0]?.canCheckout,
    };
  }
}
