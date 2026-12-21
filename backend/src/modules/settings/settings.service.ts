import { z } from 'zod';
import type { Database } from '../../db/index.js';
import { settings } from '../../db/schema.js';
import { audit } from '../../lib/audit.js';

/** No order can be smaller than this (500 units of goods, before coupons and the delivery fee). */
export const MIN_ORDER_FLOOR_PAISE = 50_000;

/** Platform-wide settings, editable by the admin. Every key has a safe default. */
export const SettingsSchema = z.object({
  /** Platform commission on goods value, in basis points (500 = 5%). A wholesaler can have an override. */
  commissionBps: z.number().int().min(0).max(5000),
  /** Delivery fee charged per wholesaler order, in paise. */
  deliveryFeePaise: z.number().int().min(0).max(100_000),
  /** Smallest order value per wholesaler, in paise (0 = no minimum). */
  minOrderPaise: z.number().int().min(MIN_ORDER_FLOOR_PAISE, 'The minimum order cannot be below 500 units').max(10_000_000),
  /** What a delivery partner earns per delivered order, in paise. */
  deliveryEarningPaise: z.number().int().min(0).max(100_000),
  /** Minutes to look for a rider before the admin is asked to choose one. */
  riderSearchMinutes: z.number().int().min(1).max(60),
});
export type PlatformSettings = z.infer<typeof SettingsSchema>;
export const settingsPatch = SettingsSchema.partial().strict();

export const DEFAULT_SETTINGS: PlatformSettings = {
  commissionBps: 500,
  deliveryFeePaise: 0,
  minOrderPaise: MIN_ORDER_FLOOR_PAISE,
  deliveryEarningPaise: 0,
  riderSearchMinutes: 5,
};

const CACHE_MS = 60_000;

export class SettingsService {
  private cache: { at: number; value: PlatformSettings } | null = null;

  constructor(private readonly db: Database) {}

  async get(): Promise<PlatformSettings> {
    if (this.cache && Date.now() - this.cache.at < CACHE_MS) return this.cache.value;
    const rows = await this.db.select().from(settings);
    const stored = Object.fromEntries(rows.map((r) => [r.key, r.value]));
    // A value saved before the 500-unit floor existed is raised to it. Otherwise one invalid value
    // would make every other saved setting (rider pay, fees) fall back to its default.
    const min = Number(stored.minOrderPaise ?? MIN_ORDER_FLOOR_PAISE);
    stored.minOrderPaise = Number.isFinite(min) ? Math.max(MIN_ORDER_FLOOR_PAISE, min) : MIN_ORDER_FLOOR_PAISE;
    const merged = SettingsSchema.safeParse({ ...DEFAULT_SETTINGS, ...stored });
    const value = merged.success ? merged.data : DEFAULT_SETTINGS;
    this.cache = { at: Date.now(), value };
    return value;
  }

  async update(adminId: string, patch: Partial<PlatformSettings>, ip: string): Promise<PlatformSettings> {
    const entries = Object.entries(patch).filter(([, v]) => v !== undefined);
    await this.db.transaction(async (tx) => {
      for (const [key, value] of entries) {
        await tx
          .insert(settings)
          .values({ key, value, updatedBy: adminId })
          .onConflictDoUpdate({ target: settings.key, set: { value, updatedBy: adminId } });
      }
      await audit(tx, { actorId: adminId, action: 'settings.update', entity: 'settings', data: patch, ip });
    });
    this.cache = null;
    return this.get();
  }
}
