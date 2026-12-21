import { and, desc, eq, sql } from 'drizzle-orm';
import type { Database } from '../../db/index.js';
import { addresses, creditAccounts } from '../../db/schema.js';
import { notFound } from '../../lib/errors.js';
import { distanceKm } from '../../lib/geo.js';
import { escapeLike } from '../../lib/like.js';
import type { Storage } from '../../lib/storage.js';
import { publicProductFilters, publicProductJoins } from './visibility.js';

export interface Shop {
  id: string;
  name: string;
  city: string;
  state: string;
  productCount: number;
  /** Up to three product photos, to recognise the shop by. */
  photos: string[];
  /** From the retailer's default address; null until both have a location. */
  distanceKm: number | null;
  /** The admin paired this retailer with the shop, so they can settle on delivery. */
  paired: boolean;
}

const MAX_SHOPS = 200;

/** Wholesalers' shops, as a retailer sees them. Only shops with something for sale are listed. */
export class ShopsService {
  constructor(
    private readonly db: Database,
    private readonly storage: Storage,
  ) {}

  /** Nearest first, then alphabetical. [q] matches the shop, its city, or anything it sells. */
  async list(retailerId: string, q?: string): Promise<Shop[]> {
    return this.query(retailerId, q ? { q } : {});
  }

  async get(retailerId: string, shopId: string): Promise<Shop> {
    const [shop] = await this.query(retailerId, { shopId });
    if (!shop) throw notFound('SHOP_NOT_FOUND', 'This shop is not open right now');
    return shop;
  }

  private async query(retailerId: string, by: { q?: string; shopId?: string }): Promise<Shop[]> {
    const pattern = by.q ? `%${escapeLike(by.q)}%` : null;
    const sells = pattern
      ? sql`p.name ILIKE ${pattern} OR p.part_number ILIKE ${pattern} OR b.name ILIKE ${pattern} OR c.name ILIKE ${pattern}`
      : sql`true`;
    const [{ rows }, [home], pairs] = await Promise.all([
      this.db.execute<{
        id: string;
        name: string;
        city: string;
        state: string;
        latitude: number | null;
        longitude: number | null;
        n: number;
        photos: string[] | null;
      }>(sql`
        SELECT w.user_id AS id, w.business_name AS name, w.city, w.state, w.latitude, w.longitude, s.n, s.photos
        FROM wholesaler_profiles w
        JOIN LATERAL (
          SELECT count(*)::int AS n, bool_or(${sells}) AS hit,
                 (array_agg(i.object_key ORDER BY p.created_at DESC) FILTER (WHERE i.object_key IS NOT NULL))[1:3] AS photos
          FROM products p
          ${publicProductJoins}
          LEFT JOIN LATERAL (SELECT pi.object_key FROM product_images pi WHERE pi.product_id = p.id
                             ORDER BY pi.sort_order, pi.created_at LIMIT 1) i ON true
          WHERE p.wholesaler_id = w.user_id AND ${sql.join(publicProductFilters(), sql` AND `)}
        ) s ON s.n > 0
        WHERE ${by.shopId ? sql`w.user_id = ${by.shopId}` : sql`true`}
          AND ${pattern ? sql`(w.business_name ILIKE ${pattern} OR w.city ILIKE ${pattern} OR s.hit)` : sql`true`}
        ORDER BY w.business_name
        LIMIT ${MAX_SHOPS}`),
      this.db
        .select({ latitude: addresses.latitude, longitude: addresses.longitude })
        .from(addresses)
        .where(eq(addresses.userId, retailerId))
        .orderBy(desc(addresses.isDefault))
        .limit(1),
      this.db
        .select({ id: creditAccounts.wholesalerId })
        .from(creditAccounts)
        .where(and(eq(creditAccounts.retailerId, retailerId), eq(creditAccounts.isActive, true), eq(creditAccounts.onDelivery, true))),
    ]);
    const paired = new Set(pairs.map((p) => p.id));
    return rows
      .map((r) => ({
        id: r.id,
        name: r.name,
        city: r.city,
        state: r.state,
        productCount: r.n,
        photos: (r.photos ?? []).map((k) => this.storage.publicUrl(k)),
        distanceKm: distanceKm(home, r),
        paired: paired.has(r.id),
      }))
      .sort((a, b) => (a.distanceKm ?? 1e9) - (b.distanceKm ?? 1e9) || a.name.localeCompare(b.name));
  }
}
