import { and, asc, count, desc, eq, inArray, isNull, max, ne, sql, type SQL } from 'drizzle-orm';
import type { z } from 'zod';
import type { Database } from '../../db/index.js';
import {
  orderItems,
  brands,
  categories,
  priceSlabs,
  productImages,
  products,
  productVariants,
  users,
  variantChanges,
  wholesalerProfiles,
} from '../../db/schema.js';
import { audit } from '../../lib/audit.js';
import { decodeCursor, paginate } from '../../lib/cursor.js';
import { badRequest, conflict, notFound } from '../../lib/errors.js';
import { escapeLike } from '../../lib/like.js';
import type { PresignedUpload, Storage } from '../../lib/storage.js';
import type { SettingsService } from '../settings/settings.service.js';
import type { NotificationService } from '../notifications/notifications.service.js';
import type {
  adminProductsQuery,
  browseQuery,
  myProductsQuery,
  ownerVariantUpdate,
  productCreate,
  productUpdate,
  VariantInput,
  variantUpdate,
} from './catalog.schemas.js';
import { pricingProblems, type Slab } from './pricing.js';
import { publicProductFilters } from './visibility.js';

type ProductRow = typeof products.$inferSelect;
type ProductStatus = ProductRow['status'];
type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];

export const MAX_IMAGES_PER_PRODUCT = 8;
export const MAX_IMAGE_BYTES = 1024 * 1024;

export interface ProductSummary {
  id: string;
  name: string;
  partNumber: string | null;
  brandName: string | null;
  categoryName: string;
  minPricePaise: number | null;
  mrpPaise: number | null;
  /** The wholesaler's shop it is sold in. Null only for old catalog items without a shop. */
  shop: { id: string; name: string; city: string } | null;
  /** Pieces that can be ordered now. */
  totalStock: number;
  thumbnailUrl: string | null;
  ratingAvg: number;
  ratingCount: number;
  status: ProductStatus;
  statusReason: string | null;
  /** Admin and the shop itself: stock or price changes waiting for the admin. */
  pendingChanges: number;
  createdAt: string;
}

/** Something a wholesaler asked to change on a published variant. */
export interface ChangeView {
  id: string;
  addStock: number;
  newPricePaise: number | null;
  newMrpPaise: number | null;
  createdAt: string;
}

export interface ChangeRequest extends ChangeView {
  status: string;
  reason: string | null;
  decidedAt: string | null;
  product: { id: string; name: string; thumbnailUrl: string | null };
  variant: { id: string; name: string; stockQty: number; pricePaise: number; mrpPaise: number };
  shop: { id: string; name: string };
}

export interface VariantView {
  id: string;
  name: string;
  sku: string | null;
  mrpPaise: number;
  pricePaise: number;
  /** Pieces that can be ordered now. */
  stockQty: number;
  minOrderQty: number;
  isActive: boolean;
  slabs: Slab[];
  /** Admin and the shop itself: what is waiting for approval. */
  pendingChange: ChangeView | null;
}

export interface ProductDetail {
  id: string;
  name: string;
  description: string | null;
  partNumber: string | null;
  hsnCode: string | null;
  gstRateBps: number;
  status: ProductStatus;
  statusReason: string | null;
  ratingAvg: number;
  ratingCount: number;
  shop: { id: string; name: string; city: string; state: string } | null;
  category: { id: string; name: string };
  brand: { id: string; name: string } | null;
  images: { id: string; url: string; sortOrder: number }[];
  variants: VariantView[];
  createdAt: string;
  updatedAt: string;
}

/** An edited, unpublished product goes (back) to the admin's approval list. */
const RESUBMIT = { status: 'pending', statusReason: null } as const;

const OUT_OF_STOCK = sql`NOT EXISTS (SELECT 1 FROM product_variants sv WHERE sv.product_id = p.id AND sv.is_active AND sv.stock_qty > 0)`;
const lowStock = (pieces: number) => sql`EXISTS (SELECT 1 FROM product_variants sv WHERE sv.product_id = p.id AND sv.is_active AND sv.stock_qty <= ${pieces})`;

function changeView(c: typeof variantChanges.$inferSelect): ChangeView {
  return {
    id: c.id,
    addStock: c.addStock,
    newPricePaise: c.newPricePaise,
    newMrpPaise: c.newMrpPaise,
    createdAt: c.createdAt.toISOString(),
  };
}

type Viewer = 'public' | 'admin' | 'owner';
const PUBLIC: Viewer = 'public';
const ADMIN: Viewer = 'admin';
const OWNER: Viewer = 'owner';

function assertPricing(v: Parameters<typeof pricingProblems>[0]): void {
  const problems = pricingProblems(v);
  if (problems.length) {
    throw badRequest('INVALID_PRICING', problems[0] as string, problems.map((message) => ({ message })));
  }
}

/**
 * Products in wholesalers' shops. A wholesaler adds them, the admin checks and publishes them (and
 * may edit anything). Once published, lower stock applies at once; more stock or a new price waits
 * for the admin.
 */
export class ProductsService {
  constructor(
    private readonly db: Database,
    private readonly storage: Storage,
    private readonly notifications: NotificationService,
    private readonly settings: SettingsService,
  ) {}

  // ================================================================ admin: catalog

  async create(adminId: string, input: z.infer<typeof productCreate>, ip: string): Promise<ProductDetail> {
    if (input.wholesalerId) await this.assertShop(input.wholesalerId);
    const id = await this.insertProduct(adminId, input.wholesalerId ?? null, 'draft', input, ip);
    return this.getAny(id);
  }

  private async insertProduct(
    actorId: string,
    wholesalerId: string | null,
    status: 'draft' | 'pending',
    input: z.infer<typeof productCreate>,
    ip: string,
  ): Promise<string> {
    await this.assertTaxonomy(input.categoryId, input.brandId ?? null);
    input.variants.forEach((v) => assertPricing(v));

    return this.db.transaction(async (tx) => {
      const [p] = await tx
        .insert(products)
        .values({
          wholesalerId,
          categoryId: input.categoryId,
          brandId: input.brandId ?? null,
          name: input.name,
          description: input.description ?? null,
          partNumber: input.partNumber ?? null,
          hsnCode: input.hsnCode ?? null,
          gstRateBps: input.gstRateBps,
          status,
        })
        .returning({ id: products.id });
      const id = (p as { id: string }).id;
      for (const v of input.variants) await this.insertVariant(tx, id, v);
      await audit(tx, { actorId, action: 'product.create', entity: 'product', entityId: id, data: { name: input.name }, ip });
      return id;
    });
  }

  async update(adminId: string, productId: string, input: z.infer<typeof productUpdate>, ip: string): Promise<ProductDetail> {
    const current = await this.row(productId);
    if (input.wholesalerId && input.wholesalerId !== current.wholesalerId) {
      // Orders, stock and invoices all belong to the shop it was sold from.
      if (current.wholesalerId) throw conflict('SHOP_FIXED', 'A product cannot move to another shop. Add it there as a new product');
      await this.assertShop(input.wholesalerId);
    }
    if (input.categoryId || input.brandId) {
      await this.assertTaxonomy(input.categoryId ?? current.categoryId, input.brandId ?? null);
    }
    await this.db.transaction(async (tx) => {
      await tx.update(products).set(input).where(eq(products.id, productId));
      await audit(tx, { actorId: adminId, action: 'product.update', entity: 'product', entityId: productId, data: input, ip });
    });
    return this.getAny(productId);
  }

  async setVisibility(
    adminId: string,
    productId: string,
    to: 'active' | 'hidden',
    reason: string | null,
    ip: string,
  ): Promise<ProductDetail> {
    const p = await this.row(productId);
    if (to === 'active') {
      if (!p.wholesalerId) throw badRequest('NO_SHOP', 'Choose the wholesaler whose shop this product belongs to first');
      const [active] = await this.db
        .select({ n: count() })
        .from(productVariants)
        .where(and(eq(productVariants.productId, productId), eq(productVariants.isActive, true)));
      if (!active?.n) throw badRequest('NO_ACTIVE_VARIANT', 'Add at least one active variant before publishing');
    }
    await this.db.transaction(async (tx) => {
      await tx
        .update(products)
        .set({ status: to, statusReason: to === 'hidden' ? reason : null })
        .where(eq(products.id, productId));
      await audit(tx, {
        actorId: adminId,
        action: to === 'active' ? 'product.publish' : 'product.hide',
        entity: 'product',
        entityId: productId,
        data: { from: p.status, ...(reason ? { reason } : {}) },
        ip,
      });
    });
    if (to === 'active' && p.status !== 'active' && p.wholesalerId) {
      this.notifications.notifyUsers([p.wholesalerId], {
        title: 'Product approved',
        body: `${p.name} is now in your shop`,
        data: { type: 'product', productId },
      });
    }
    return this.getAny(productId);
  }

  /** Refuses a product a wholesaler added. They see the reason, fix it, and it comes back for approval. */
  async reject(adminId: string, productId: string, reason: string, ip: string): Promise<ProductDetail> {
    const p = await this.db.transaction(async (tx) => {
      const [row] = await tx
        .update(products)
        .set({ status: 'blocked', statusReason: reason })
        .where(and(eq(products.id, productId), eq(products.status, 'pending')))
        .returning();
      if (!row) throw conflict('NOT_PENDING', 'This product is not waiting for approval');
      await audit(tx, { actorId: adminId, action: 'product.reject', entity: 'product', entityId: productId, data: { reason }, ip });
      return row;
    });
    if (p.wholesalerId) {
      this.notifications.notifyUsers([p.wholesalerId], {
        title: 'Product needs a change',
        body: `${p.name}: ${reason}`,
        data: { type: 'product', productId },
      });
    }
    return this.getAny(productId);
  }

  async addVariant(productId: string, input: VariantInput): Promise<ProductDetail> {
    await this.row(productId);
    assertPricing(input);
    await this.assertVariantRoom(this.db, productId);
    await this.db.transaction((tx) => this.insertVariant(tx, productId, input));
    return this.getAny(productId);
  }

  async updateVariant(variantId: string, input: z.infer<typeof variantUpdate>): Promise<ProductDetail> {
    const [variant] = await this.db.select().from(productVariants).where(eq(productVariants.id, variantId));
    if (!variant) throw notFound('VARIANT_NOT_FOUND', 'Variant not found');

    const slabs =
      input.slabs ??
      (await this.db
        .select({ minQty: priceSlabs.minQty, pricePaise: priceSlabs.pricePaise })
        .from(priceSlabs)
        .where(eq(priceSlabs.variantId, variantId)));
    assertPricing({
      mrpPaise: input.mrpPaise ?? variant.mrpPaise,
      pricePaise: input.pricePaise ?? variant.pricePaise,
      minOrderQty: input.minOrderQty ?? variant.minOrderQty,
      slabs,
    });

    const { slabs: newSlabs, ...fields } = input;
    await this.db.transaction(async (tx) => {
      if (Object.keys(fields).length) {
        await tx.update(productVariants).set(fields).where(eq(productVariants.id, variantId));
      }
      if (newSlabs) {
        await tx.delete(priceSlabs).where(eq(priceSlabs.variantId, variantId));
        if (newSlabs.length) await tx.insert(priceSlabs).values(newSlabs.map((s) => ({ variantId, ...s })));
      }
    });
    return this.getAny(variant.productId);
  }

  /** Step 1 of an image upload: a short-lived URL the client PUTs the WebP file to, straight to R2. */
  async imageUploadUrl(productId: string, sizeBytes: number): Promise<{ objectKey: string; upload: PresignedUpload }> {
    await this.row(productId);
    await this.assertImageRoom(productId);
    const objectKey = `products/${productId}/${crypto.randomUUID()}.webp`;
    return { objectKey, upload: this.storage.presignUpload(objectKey, 'image/webp', sizeBytes) };
  }

  /** Step 2: after the upload succeeds, attach it. The object is checked in R2 before it is accepted. */
  async attachImage(productId: string, objectKey: string): Promise<ProductDetail> {
    await this.row(productId);
    const expected = new RegExp(`^products/${productId}/[0-9a-f-]{36}\\.webp$`);
    if (!expected.test(objectKey)) throw badRequest('INVALID_IMAGE_KEY', 'This image does not belong to this product');
    await this.assertImageRoom(productId);

    const object = await this.storage.head(objectKey);
    if (!object) throw badRequest('IMAGE_NOT_UPLOADED', 'Upload the image before attaching it');
    if (object.size > MAX_IMAGE_BYTES || object.contentType !== 'image/webp') {
      throw badRequest('INVALID_IMAGE', 'Images must be WebP and at most 1 MB');
    }

    const [last] = await this.db
      .select({ n: max(productImages.sortOrder) })
      .from(productImages)
      .where(eq(productImages.productId, productId));
    await this.db.insert(productImages).values({ productId, objectKey, sortOrder: (last?.n ?? -1) + 1 });
    return this.getAny(productId);
  }

  async removeImage(productId: string, imageId: string): Promise<ProductDetail> {
    await this.row(productId);
    const deleted = await this.db
      .delete(productImages)
      .where(and(eq(productImages.id, imageId), eq(productImages.productId, productId)))
      .returning({ id: productImages.id });
    if (deleted.length === 0) throw notFound('IMAGE_NOT_FOUND', 'Image not found');
    // The R2 object is left for a periodic cleanup job: invoices and caches may still reference it briefly.
    return this.getAny(productId);
  }

  // ================================================================ admin: stock and price requests

  async listChanges(status: 'pending' | 'done', wholesalerId?: string): Promise<ChangeRequest[]> {
    const rows = await this.db
      .select({
        c: variantChanges,
        v: productVariants,
        p: { id: products.id, name: products.name },
        shop: wholesalerProfiles.businessName,
        thumb: sql<string | null>`(SELECT i.object_key FROM product_images i WHERE i.product_id = ${products.id}
          ORDER BY i.sort_order, i.created_at LIMIT 1)`,
      })
      .from(variantChanges)
      .innerJoin(productVariants, eq(productVariants.id, variantChanges.variantId))
      .innerJoin(products, eq(products.id, productVariants.productId))
      .innerJoin(wholesalerProfiles, eq(wholesalerProfiles.userId, variantChanges.wholesalerId))
      .where(
        and(
          status === 'pending' ? eq(variantChanges.status, 'pending') : inArray(variantChanges.status, ['approved', 'rejected']),
          wholesalerId ? eq(variantChanges.wholesalerId, wholesalerId) : undefined,
        ),
      )
      .orderBy(status === 'pending' ? asc(variantChanges.createdAt) : desc(variantChanges.decidedAt))
      .limit(200);
    return rows.map((r) => ({
      ...changeView(r.c),
      status: r.c.status,
      reason: r.c.reason,
      decidedAt: r.c.decidedAt?.toISOString() ?? null,
      product: { ...r.p, thumbnailUrl: r.thumb ? this.storage.publicUrl(r.thumb) : null },
      variant: { id: r.v.id, name: r.v.name, stockQty: r.v.stockQty, pricePaise: r.v.pricePaise, mrpPaise: r.v.mrpPaise },
      shop: { id: r.c.wholesalerId, name: r.shop },
    }));
  }

  /** Approves (applying it at once) or refuses a request. The row locks stop it being applied twice. */
  async decideChange(adminId: string, changeId: string, approve: boolean, reason: string | null, ip: string): Promise<{ ok: true }> {
    const [target] = await this.db.select({ variantId: variantChanges.variantId }).from(variantChanges).where(eq(variantChanges.id, changeId));
    if (!target) throw notFound('CHANGE_NOT_FOUND', 'Request not found');
    const told = await this.db.transaction(async (tx) => {
      // Same order of locks as the wholesaler's own update: variant first, then the request.
      const [v] = await tx.select().from(productVariants).where(eq(productVariants.id, target.variantId)).for('update');
      const [c] = await tx.select().from(variantChanges).where(eq(variantChanges.id, changeId)).for('update');
      if (!v || c?.status !== 'pending') throw conflict('CHANGE_NOT_WAITING', 'This request is no longer waiting. Refresh the page');
      if (approve) {
        const mrpPaise = c.newMrpPaise ?? v.mrpPaise;
        const pricePaise = c.newPricePaise ?? v.pricePaise;
        assertPricing({ mrpPaise, pricePaise, minOrderQty: v.minOrderQty, slabs: await this.slabsOf(tx, v.id) });
        await tx
          .update(productVariants)
          .set({ stockQty: v.stockQty + c.addStock, mrpPaise, pricePaise })
          .where(eq(productVariants.id, v.id));
      }
      await tx
        .update(variantChanges)
        .set({ status: approve ? 'approved' : 'rejected', reason, decidedBy: adminId, decidedAt: new Date() })
        .where(eq(variantChanges.id, changeId));
      await audit(tx, {
        actorId: adminId,
        action: approve ? 'stock.approve' : 'stock.reject',
        entity: 'product_variant',
        entityId: v.id,
        data: { addStock: c.addStock, newPricePaise: c.newPricePaise, newMrpPaise: c.newMrpPaise, ...(reason ? { reason } : {}) },
        ip,
      });
      const [p] = await tx.select({ name: products.name }).from(products).where(eq(products.id, v.productId));
      return { wholesalerId: c.wholesalerId, productId: v.productId, name: `${p?.name ?? ''} (${v.name})` };
    });
    this.notifications.notifyUsers([told.wholesalerId], {
      title: approve ? 'Update approved' : 'Update not approved',
      body: approve ? `${told.name} is updated in your shop` : `${told.name}: ${reason ?? ''}`,
      data: { type: 'product', productId: told.productId },
    });
    return { ok: true };
  }

  listAll(q: z.infer<typeof adminProductsQuery>) {
    return this.list(ADMIN, q, [
      q.status ? sql`p.status = ${q.status}` : undefined,
      q.categoryId ? sql`(p.category_id = ${q.categoryId} OR c.parent_id = ${q.categoryId})` : undefined,
      q.wholesalerId ? sql`p.wholesaler_id = ${q.wholesalerId}` : undefined,
      q.stock === 'out' ? OUT_OF_STOCK : undefined,
    ]);
  }

  async getAny(productId: string): Promise<ProductDetail> {
    return this.detail(await this.row(productId), ADMIN);
  }

  /**
   * The admin deletes a product. One that was never ordered is removed with its variants and photos;
   * one in past orders is hidden for good (orders keep pointing at it) and disappears from every list.
   */
  async remove(adminId: string, productId: string, ip: string): Promise<{ removed: boolean }> {
    const p = await this.row(productId);
    const [used] = await this.db.select({ id: orderItems.id }).from(orderItems).where(eq(orderItems.productId, productId)).limit(1);
    await this.db.transaction(async (tx) => {
      if (used) {
        await tx
          .update(products)
          .set({ deletedAt: new Date(), status: 'hidden', statusReason: 'Deleted by the admin' })
          .where(eq(products.id, productId));
      } else {
        await tx.delete(products).where(eq(products.id, productId));
      }
      await audit(tx, { actorId: adminId, action: 'product.delete', entity: 'product', entityId: productId, data: { name: p.name, keptForOrders: !!used }, ip });
    });
    return { removed: !used };
  }

  // ================================================================ wholesalers: their own shop

  async listMine(wholesalerId: string, q: z.infer<typeof myProductsQuery>) {
    return this.list(OWNER, q, [
      sql`p.wholesaler_id = ${wholesalerId}`,
      q.status ? sql`p.status = ${q.status}` : undefined,
      q.stock === 'out' ? OUT_OF_STOCK : undefined,
      q.stock === 'low' ? lowStock((await this.settings.get()).lowStockPieces) : undefined,
    ]);
  }

  async getMine(wholesalerId: string, productId: string): Promise<ProductDetail> {
    return this.detail(await this.ownRow(this.db, wholesalerId, productId), OWNER);
  }

  async createMine(wholesalerId: string, input: z.infer<typeof productCreate>, ip: string): Promise<ProductDetail> {
    const id = await this.insertProduct(wholesalerId, wholesalerId, 'pending', input, ip);
    return this.getMine(wholesalerId, id);
  }

  /** Details can be edited until the admin publishes the product; afterwards only the admin changes them. */
  async updateMine(wholesalerId: string, productId: string, input: z.infer<typeof productUpdate>, ip: string): Promise<ProductDetail> {
    const { wholesalerId: _shop, ...fields } = input;
    await this.db.transaction(async (tx) => {
      const p = await this.editableRow(tx, wholesalerId, productId);
      if (fields.categoryId || fields.brandId) {
        await this.assertTaxonomy(fields.categoryId ?? p.categoryId, fields.brandId ?? null);
      }
      await tx.update(products).set({ ...fields, ...RESUBMIT }).where(eq(products.id, productId));
      await audit(tx, { actorId: wholesalerId, action: 'product.update', entity: 'product', entityId: productId, data: fields, ip });
    });
    return this.getMine(wholesalerId, productId);
  }

  async addMyVariant(wholesalerId: string, productId: string, input: VariantInput): Promise<ProductDetail> {
    assertPricing(input);
    await this.db.transaction(async (tx) => {
      await this.editableRow(tx, wholesalerId, productId);
      await this.assertVariantRoom(tx, productId);
      await this.insertVariant(tx, productId, input);
      await tx.update(products).set(RESUBMIT).where(eq(products.id, productId));
    });
    return this.getMine(wholesalerId, productId);
  }

  /**
   * Stock and price of one variant. Before publishing, everything applies directly. On a published
   * product, less stock and hiding or showing it apply at once (so nothing is oversold), while more
   * stock or another price becomes a request to the admin. Asking again replaces the waiting request.
   */
  async updateMyVariant(
    wholesalerId: string,
    variantId: string,
    input: z.infer<typeof ownerVariantUpdate>,
    ip: string,
  ): Promise<ProductDetail> {
    const [found] = await this.db.select({ productId: productVariants.productId }).from(productVariants).where(eq(productVariants.id, variantId));
    if (!found) throw notFound('VARIANT_NOT_FOUND', 'Variant not found');
    await this.db.transaction(async (tx) => {
      const p = await this.ownRow(tx, wholesalerId, found.productId, true);
      const [v] = await tx.select().from(productVariants).where(eq(productVariants.id, variantId)).for('update');
      if (!v) throw notFound('VARIANT_NOT_FOUND', 'Variant not found');
      assertPricing({
        mrpPaise: input.mrpPaise ?? v.mrpPaise,
        pricePaise: input.pricePaise ?? v.pricePaise,
        minOrderQty: input.minOrderQty ?? v.minOrderQty,
        slabs: await this.slabsOf(tx, variantId),
      });

      if (p.status !== 'active') {
        await tx.update(productVariants).set(input).where(eq(productVariants.id, variantId));
        await tx.update(products).set(RESUBMIT).where(eq(products.id, p.id));
        return;
      }
      if (input.name !== undefined || input.minOrderQty !== undefined || input.sku !== undefined) {
        throw conflict('ASK_ADMIN', 'This product is published. Ask the admin to change its details');
      }
      const lower = input.stockQty !== undefined && input.stockQty < v.stockQty;
      if (lower || input.isActive !== undefined) {
        await tx
          .update(productVariants)
          .set({ ...(lower ? { stockQty: input.stockQty } : {}), ...(input.isActive !== undefined ? { isActive: input.isActive } : {}) })
          .where(eq(productVariants.id, variantId));
      }

      const [waiting] = await tx
        .select()
        .from(variantChanges)
        .where(and(eq(variantChanges.variantId, variantId), eq(variantChanges.status, 'pending')))
        .for('update');
      // Left out = keep what was already asked for; the same as now = no longer ask for it.
      const ask = (wanted: number | undefined, now: number, waitingFor: number | null) =>
        wanted === undefined ? waitingFor : wanted === now ? null : wanted;
      const next = {
        addStock: input.stockQty === undefined ? (waiting?.addStock ?? 0) : Math.max(0, input.stockQty - v.stockQty),
        newPricePaise: ask(input.pricePaise, v.pricePaise, waiting?.newPricePaise ?? null),
        newMrpPaise: ask(input.mrpPaise, v.mrpPaise, waiting?.newMrpPaise ?? null),
      };
      const asks = next.addStock > 0 || next.newPricePaise !== null || next.newMrpPaise !== null;
      // A changed request is a new one, so the admin can only approve exactly what is on the screen.
      if (waiting) {
        await tx.update(variantChanges).set({ status: 'withdrawn', decidedAt: new Date() }).where(eq(variantChanges.id, waiting.id));
      }
      if (asks) await tx.insert(variantChanges).values({ variantId, wholesalerId, ...next });
      await audit(tx, {
        actorId: wholesalerId,
        action: 'stock.update',
        entity: 'product_variant',
        entityId: variantId,
        data: { ...input, stockBefore: v.stockQty },
        ip,
      });
    });
    return this.getMine(wholesalerId, found.productId);
  }

  /** Photos of the wholesaler's own product, until it is published. */
  async myImageUploadUrl(wholesalerId: string, productId: string, sizeBytes: number) {
    await this.editableRow(this.db, wholesalerId, productId);
    return this.imageUploadUrl(productId, sizeBytes);
  }

  async attachMyImage(wholesalerId: string, productId: string, objectKey: string): Promise<ProductDetail> {
    await this.editableRow(this.db, wholesalerId, productId);
    await this.attachImage(productId, objectKey);
    return this.getMine(wholesalerId, productId);
  }

  async removeMyImage(wholesalerId: string, productId: string, imageId: string): Promise<ProductDetail> {
    await this.editableRow(this.db, wholesalerId, productId);
    await this.removeImage(productId, imageId);
    return this.getMine(wholesalerId, productId);
  }

  // ================================================================ buyers

  browse(q: z.infer<typeof browseQuery>) {
    return this.list(PUBLIC, q, [
      ...publicProductFilters(),
      q.categoryId ? sql`(p.category_id = ${q.categoryId} OR c.parent_id = ${q.categoryId})` : undefined,
      q.brandId ? sql`p.brand_id = ${q.brandId}` : undefined,
      q.shopId ? sql`p.wholesaler_id = ${q.shopId}` : undefined,
    ]);
  }

  /** Buyer-visible summaries for the given products, in the given order. Hidden products are skipped. */
  async summariesByIds(ids: string[]): Promise<ProductSummary[]> {
    if (ids.length === 0) return [];
    const { items } = await this.list(PUBLIC, { limit: ids.length }, [
      ...publicProductFilters(),
      sql`p.id IN (${sql.join(
        ids.map((id) => sql`${id}::uuid`),
        sql`, `,
      )})`,
    ]);
    const byId = new Map(items.map((i) => [i.id, i]));
    return ids.flatMap((id) => byId.get(id) ?? []);
  }

  async getPublic(productId: string): Promise<ProductDetail> {
    const rows = await this.db.execute<{ id: string }>(sql`
      SELECT p.id FROM products p
      JOIN categories c ON c.id = p.category_id
      LEFT JOIN brands b ON b.id = p.brand_id
      WHERE p.id = ${productId} AND ${sql.join(publicProductFilters(), sql` AND `)}`);
    if (rows.rows.length === 0) throw notFound('PRODUCT_NOT_FOUND', 'Product not found');
    return this.detail(await this.row(productId), PUBLIC);
  }

  // ================================================================ internals

  private async list(
    viewer: Viewer,
    q: { q?: string | undefined; limit: number; cursor?: string | undefined },
    extra: (SQL | undefined)[],
  ): Promise<{ items: ProductSummary[]; nextCursor: string | null }> {
    const filters = extra.filter((f): f is SQL => f !== undefined);
    filters.push(sql`p.deleted_at IS NULL`); // deleted products are kept only for past orders
    if (q.q) {
      const pattern = `%${escapeLike(q.q)}%`;
      filters.push(sql`(p.name ILIKE ${pattern} OR p.part_number ILIKE ${pattern} OR b.name ILIKE ${pattern}
        OR c.name ILIKE ${pattern} OR w.business_name ILIKE ${pattern})`);
    }
    if (q.cursor) {
      const c = decodeCursor(q.cursor);
      filters.push(sql`(p.created_at, p.id) < (${c.createdAt.toISOString()}::timestamptz, ${c.id}::uuid)`);
    }
    const where = filters.length ? sql`WHERE ${sql.join(filters, sql` AND `)}` : sql``;

    const { rows } = await this.db.execute<{
      id: string;
      name: string;
      part_number: string | null;
      status: ProductStatus;
      status_reason: string | null;
      rating_avg: number;
      rating_count: number;
      created_at: Date;
      brand_name: string | null;
      category_name: string;
      min_price_paise: string | null;
      mrp_paise: string | null;
      total_stock: string;
      pending_changes: number;
      shop_id: string | null;
      shop_name: string | null;
      shop_city: string | null;
      thumb_key: string | null;
    }>(sql`
      SELECT p.id, p.name, p.part_number, p.status, p.status_reason, p.rating_avg, p.rating_count, p.created_at,
             b.name AS brand_name, c.name AS category_name,
             pv.price_paise AS min_price_paise, pv.mrp_paise,
             (SELECT COALESCE(SUM(v.stock_qty), 0) FROM product_variants v
               WHERE v.product_id = p.id AND v.is_active) AS total_stock,
             (SELECT count(*)::int FROM variant_changes vc JOIN product_variants v ON v.id = vc.variant_id
               WHERE v.product_id = p.id AND vc.status = 'pending') AS pending_changes,
             w.user_id AS shop_id, w.business_name AS shop_name, w.city AS shop_city,
             (SELECT i.object_key FROM product_images i
               WHERE i.product_id = p.id ORDER BY i.sort_order, i.created_at LIMIT 1) AS thumb_key
      FROM products p
      JOIN categories c ON c.id = p.category_id
      LEFT JOIN brands b ON b.id = p.brand_id
      LEFT JOIN wholesaler_profiles w ON w.user_id = p.wholesaler_id
      LEFT JOIN LATERAL (
        SELECT v.price_paise, v.mrp_paise FROM product_variants v
        WHERE v.product_id = p.id AND v.is_active ORDER BY v.price_paise LIMIT 1
      ) pv ON true
      ${where}
      ORDER BY p.created_at DESC, p.id DESC
      LIMIT ${q.limit + 1}`);

    const mapped = rows.map((r) => ({
      id: r.id,
      createdAt: new Date(r.created_at),
      summary: {
        id: r.id,
        name: r.name,
        partNumber: r.part_number,
        brandName: r.brand_name,
        categoryName: r.category_name,
        minPricePaise: r.min_price_paise === null ? null : Number(r.min_price_paise),
        mrpPaise: r.mrp_paise === null ? null : Number(r.mrp_paise),
        shop: r.shop_id ? { id: r.shop_id, name: r.shop_name ?? '', city: r.shop_city ?? '' } : null,
        totalStock: Number(r.total_stock),
        thumbnailUrl: r.thumb_key ? this.storage.publicUrl(r.thumb_key) : null,
        ratingAvg: Number(r.rating_avg),
        ratingCount: Number(r.rating_count),
        status: r.status,
        statusReason: viewer === 'public' ? null : r.status_reason,
        pendingChanges: viewer === 'public' ? 0 : r.pending_changes,
        createdAt: new Date(r.created_at).toISOString(),
      } satisfies ProductSummary,
    }));
    const { page, nextCursor } = paginate(mapped, q.limit);
    return { items: page.map((r) => r.summary), nextCursor };
  }

  private async detail(p: ProductRow, viewer: Viewer): Promise<ProductDetail> {
    const [variants, images, [category], brand, [shop]] = await Promise.all([
      this.db
        .select()
        .from(productVariants)
        .where(
          viewer !== 'public'
            ? eq(productVariants.productId, p.id)
            : and(eq(productVariants.productId, p.id), eq(productVariants.isActive, true)),
        )
        .orderBy(asc(productVariants.pricePaise), asc(productVariants.createdAt)),
      this.db
        .select()
        .from(productImages)
        .where(eq(productImages.productId, p.id))
        .orderBy(asc(productImages.sortOrder), asc(productImages.createdAt)),
      this.db.select({ id: categories.id, name: categories.name }).from(categories).where(eq(categories.id, p.categoryId)),
      p.brandId
        ? this.db.select({ id: brands.id, name: brands.name }).from(brands).where(eq(brands.id, p.brandId))
        : Promise.resolve([]),
      p.wholesalerId
        ? this.db
            .select({
              id: wholesalerProfiles.userId,
              name: wholesalerProfiles.businessName,
              city: wholesalerProfiles.city,
              state: wholesalerProfiles.state,
            })
            .from(wholesalerProfiles)
            .where(eq(wholesalerProfiles.userId, p.wholesalerId))
        : Promise.resolve([]),
    ]);
    const variantIds = variants.map((v) => v.id);

    const [slabs, waiting] = await Promise.all([
      variantIds.length
        ? this.db.select().from(priceSlabs).where(inArray(priceSlabs.variantId, variantIds)).orderBy(asc(priceSlabs.minQty))
        : Promise.resolve([]),
      variantIds.length && viewer !== 'public'
        ? this.db
            .select()
            .from(variantChanges)
            .where(and(inArray(variantChanges.variantId, variantIds), eq(variantChanges.status, 'pending')))
        : Promise.resolve([]),
    ]);

    return {
      id: p.id,
      name: p.name,
      description: p.description,
      partNumber: p.partNumber,
      hsnCode: p.hsnCode,
      gstRateBps: p.gstRateBps,
      status: p.status,
      statusReason: viewer === 'public' ? null : p.statusReason,
      shop: shop ?? null,
      ratingAvg: p.ratingAvg,
      ratingCount: p.ratingCount,
      category: category ?? { id: p.categoryId, name: '' },
      brand: brand[0] ?? null,
      images: images.map((i) => ({ id: i.id, url: this.storage.publicUrl(i.objectKey), sortOrder: i.sortOrder })),
      variants: variants.map((v) => {
        const change = waiting.find((c) => c.variantId === v.id);
        return {
          id: v.id,
          name: v.name,
          sku: v.sku,
          mrpPaise: v.mrpPaise,
          pricePaise: v.pricePaise,
          stockQty: v.stockQty,
          minOrderQty: v.minOrderQty,
          isActive: v.isActive,
          slabs: slabs.filter((s) => s.variantId === v.id).map((s) => ({ minQty: s.minQty, pricePaise: s.pricePaise })),
          pendingChange: change ? changeView(change) : null,
        };
      }),
      createdAt: p.createdAt.toISOString(),
      updatedAt: p.updatedAt.toISOString(),
    };
  }

  private async row(productId: string): Promise<ProductRow> {
    const [p] = await this.db.select().from(products).where(and(eq(products.id, productId), isNull(products.deletedAt)));
    if (!p) throw notFound('PRODUCT_NOT_FOUND', 'Product not found');
    return p;
  }

  /** The wholesaler's own product; anyone else's looks missing. */
  private async ownRow(db: Database | Tx, wholesalerId: string, productId: string, lock = false): Promise<ProductRow> {
    const q = db.select().from(products).where(and(eq(products.id, productId), eq(products.wholesalerId, wholesalerId), isNull(products.deletedAt)));
    const [p] = lock ? await q.for('update') : await q;
    if (!p) throw notFound('PRODUCT_NOT_FOUND', 'Product not found');
    return p;
  }

  private async editableRow(db: Database | Tx, wholesalerId: string, productId: string): Promise<ProductRow> {
    const p = await this.ownRow(db, wholesalerId, productId, true);
    if (p.status === 'active') throw conflict('ASK_ADMIN', 'This product is published. Ask the admin to change its details');
    return p;
  }

  private slabsOf(db: Database | Tx, variantId: string): Promise<Slab[]> {
    return db
      .select({ minQty: priceSlabs.minQty, pricePaise: priceSlabs.pricePaise })
      .from(priceSlabs)
      .where(eq(priceSlabs.variantId, variantId));
  }

  private async assertShop(wholesalerId: string): Promise<void> {
    const [u] = await this.db
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.id, wholesalerId), eq(users.role, 'wholesaler'), ne(users.status, 'blocked'), sql`${users.deletedAt} IS NULL`));
    if (!u) throw badRequest('INVALID_WHOLESALER', 'Choose a wholesaler');
  }

  private async assertVariantRoom(db: Database | Tx, productId: string): Promise<void> {
    const [existing] = await db.select({ n: count() }).from(productVariants).where(eq(productVariants.productId, productId));
    if ((existing?.n ?? 0) >= 20) throw badRequest('TOO_MANY_VARIANTS', 'A product can have at most 20 variants');
  }

  private async assertTaxonomy(categoryId: string, brandId: string | null): Promise<void> {
    const [c] = await this.db
      .select({ isActive: categories.isActive })
      .from(categories)
      .where(eq(categories.id, categoryId));
    if (!c?.isActive) throw badRequest('INVALID_CATEGORY', 'Choose an active category');
    if (brandId) {
      const [b] = await this.db.select({ isActive: brands.isActive }).from(brands).where(eq(brands.id, brandId));
      if (!b?.isActive) throw badRequest('INVALID_BRAND', 'Choose an active brand');
    }
  }

  private async assertImageRoom(productId: string): Promise<void> {
    const [n] = await this.db
      .select({ n: count() })
      .from(productImages)
      .where(eq(productImages.productId, productId));
    if ((n?.n ?? 0) >= MAX_IMAGES_PER_PRODUCT) {
      throw badRequest('TOO_MANY_IMAGES', `A product can have at most ${MAX_IMAGES_PER_PRODUCT} images`);
    }
  }

  private async insertVariant(tx: Pick<Database, 'insert'>, productId: string, v: VariantInput): Promise<void> {
    const [row] = await tx
      .insert(productVariants)
      .values({
        productId,
        name: v.name,
        sku: v.sku ?? null,
        mrpPaise: v.mrpPaise,
        pricePaise: v.pricePaise,
        minOrderQty: v.minOrderQty,
        stockQty: v.stockQty,
      })
      .returning({ id: productVariants.id });
    const variantId = (row as { id: string }).id;
    if (v.slabs.length) await tx.insert(priceSlabs).values(v.slabs.map((s) => ({ variantId, ...s })));
  }
}
