import { z } from 'zod';
import type { Database } from '../../db/index.js';
import { settings } from '../../db/schema.js';
import { audit } from '../../lib/audit.js';

/** Platform-wide settings, editable by the admin. Every key has a safe default. */
export const SettingsSchema = z.object({
  /** Platform commission on goods value, in basis points (500 = 5%). A wholesaler can have an override. */
  commissionBps: z.number().int().min(0).max(5000),
  /** Delivery fee charged per wholesaler order, in paise. */
  deliveryFeePaise: z.number().int().min(0).max(100_000),
  /** Smallest order value per wholesaler, in paise (0 = no minimum). */
  minOrderPaise: z.number().int().min(0).max(10_000_000),
  /** What a delivery partner earns per delivered order, in paise. */
  deliveryEarningPaise: z.number().int().min(0).max(100_000),
  /** Minutes to look for a rider before the admin is asked to choose one. */
  riderSearchMinutes: z.number().int().min(1).max(60),
  /** A packed order nobody took is offered to riders again after this many minutes... */
  offerRepeatMinutes: z.number().int().min(1).max(30),
  /** ...until it has waited this long. */
  offerStopMinutes: z.number().int().min(5).max(240),
  /** How many deliveries one rider can have at the same time. */
  maxActiveDeliveries: z.number().int().min(1).max(20),
  /** Wrong delivery codes allowed before only the admin can unlock the order. */
  deliveryCodeTries: z.number().int().min(3).max(20),
  /** Minutes a shop has to answer a new order before the admin is alerted. */
  shopWaitMinutes: z.number().int().min(1).max(240),
  /** Minutes a rider chosen by the admin has to accept before the admin is alerted. */
  riderWaitMinutes: z.number().int().min(1).max(60),
  /** A product counts as low on stock at this many pieces or fewer. */
  lowStockPieces: z.number().int().min(0).max(1000),
  /** Days to settle, filled in for a new shop pair. */
  settleLaterDays: z.number().int().min(1).max(365),
  /** Hours after delivery during which a retailer can ask for a replacement (0 = replacements off). */
  replacementWindowHours: z.number().int().min(0).max(720),
  /** Typical minutes a shop takes to pack an accepted order; used for the delivery estimate. */
  packMinutes: z.number().int().min(1).max(240),
  /** Average rider speed in km/h, for the delivery estimate. */
  riderSpeedKmh: z.number().int().min(5).max(80),
});
export type PlatformSettings = z.infer<typeof SettingsSchema>;
export const settingsPatch = SettingsSchema.partial().strict();

export const DEFAULT_SETTINGS: PlatformSettings = {
  commissionBps: 500,
  deliveryFeePaise: 0,
  minOrderPaise: 50_000,
  deliveryEarningPaise: 0,
  riderSearchMinutes: 5,
  offerRepeatMinutes: 2,
  offerStopMinutes: 30,
  maxActiveDeliveries: 3,
  deliveryCodeTries: 10,
  shopWaitMinutes: 15,
  riderWaitMinutes: 5,
  lowStockPieces: 5,
  settleLaterDays: 15,
  replacementWindowHours: 48,
  packMinutes: 20,
  riderSpeedKmh: 20,
};

const CACHE_MS = 60_000;

export class SettingsService {
  private cache: { at: number; value: PlatformSettings } | null = null;

  constructor(private readonly db: Database) {}

  async get(): Promise<PlatformSettings> {
    if (this.cache && Date.now() - this.cache.at < CACHE_MS) return this.cache.value;
    const rows = await this.db.select().from(settings);
    const value: PlatformSettings = { ...DEFAULT_SETTINGS };
    // Checked one by one, so a single bad value does not reset all the others.
    for (const { key, value: stored } of rows) {
      if (!(key in SettingsSchema.shape)) continue;
      const k = key as keyof PlatformSettings;
      const parsed = SettingsSchema.shape[k].safeParse(stored);
      if (parsed.success) value[k] = parsed.data;
    }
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
