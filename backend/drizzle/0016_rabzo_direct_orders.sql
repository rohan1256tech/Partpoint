ALTER TYPE "public"."payment_method" ADD VALUE 'on_delivery';--> statement-breakpoint
ALTER TYPE "public"."product_status" ADD VALUE 'pending';--> statement-breakpoint
CREATE TABLE "commission_receipts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"wholesaler_id" uuid NOT NULL,
	"amount_paise" bigint NOT NULL,
	"reference" text NOT NULL,
	"note" text,
	"received_at" timestamp with time zone NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "commission_receipts_amount_ck" CHECK ("commission_receipts"."amount_paise" > 0)
);
--> statement-breakpoint
CREATE TABLE "variant_changes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"variant_id" uuid NOT NULL,
	"wholesaler_id" uuid NOT NULL,
	"add_stock" integer DEFAULT 0 NOT NULL,
	"new_price_paise" bigint,
	"new_mrp_paise" bigint,
	"status" text DEFAULT 'pending' NOT NULL,
	"reason" text,
	"decided_by" uuid,
	"decided_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "variant_changes_stock_ck" CHECK ("variant_changes"."add_stock" >= 0),
	CONSTRAINT "variant_changes_status_ck" CHECK ("variant_changes"."status" IN ('pending', 'approved', 'rejected', 'withdrawn'))
);
--> statement-breakpoint
ALTER TABLE "credit_accounts" ADD COLUMN "on_delivery" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "direct" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "packed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "last_offered_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "no_rider_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "collected_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "settled_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "cancelled_by" text;--> statement-breakpoint
ALTER TABLE "product_variants" ADD COLUMN "stock_qty" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "wholesaler_id" uuid;--> statement-breakpoint
ALTER TABLE "commission_receipts" ADD CONSTRAINT "commission_receipts_wholesaler_id_users_id_fk" FOREIGN KEY ("wholesaler_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commission_receipts" ADD CONSTRAINT "commission_receipts_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "variant_changes" ADD CONSTRAINT "variant_changes_variant_id_product_variants_id_fk" FOREIGN KEY ("variant_id") REFERENCES "public"."product_variants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "variant_changes" ADD CONSTRAINT "variant_changes_wholesaler_id_users_id_fk" FOREIGN KEY ("wholesaler_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "variant_changes" ADD CONSTRAINT "variant_changes_decided_by_users_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "commission_receipts_wholesaler_idx" ON "commission_receipts" USING btree ("wholesaler_id","received_at");--> statement-breakpoint
CREATE UNIQUE INDEX "variant_changes_one_pending_uq" ON "variant_changes" USING btree ("variant_id") WHERE "variant_changes"."status" = 'pending';--> statement-breakpoint
CREATE INDEX "variant_changes_status_idx" ON "variant_changes" USING btree ("status","created_at");--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_wholesaler_id_users_id_fk" FOREIGN KEY ("wholesaler_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "orders_unassigned_idx" ON "orders" USING btree ("last_offered_at") WHERE "orders"."status" = 'packed';--> statement-breakpoint
CREATE INDEX "products_wholesaler_idx" ON "products" USING btree ("wholesaler_id","status");--> statement-breakpoint
ALTER TABLE "product_variants" ADD CONSTRAINT "product_variants_stock_ck" CHECK ("product_variants"."stock_qty" >= 0);--> statement-breakpoint
-- Orders so far were collected and paid out by the platform.
UPDATE "orders" SET "direct" = false;--> statement-breakpoint
-- Orders nobody has been given yet cannot continue: from now on a retailer picks the shop.
INSERT INTO "order_events" ("order_id", "status", "note")
  SELECT "id", 'cancelled', 'Please order again from a shop in the new app' FROM "orders" WHERE "status" = 'placed' AND "wholesaler_id" IS NULL;--> statement-breakpoint
UPDATE "orders" SET "status" = 'cancelled', "cancelled_by" = 'admin', "cancel_reason" = 'Please order again from a shop in the new app'
  WHERE "status" = 'placed' AND "wholesaler_id" IS NULL;--> statement-breakpoint
UPDATE "orders" SET "packed_at" = "updated_at" WHERE "status" = 'packed';--> statement-breakpoint
-- Every catalog item goes into the shop of each wholesaler that stocked it. The one with the most
-- stock keeps the original (so past orders, reviews and wishlists still point to it); others get a copy.
DO $$
DECLARE
  o record;
  v record;
  new_product uuid;
  new_variant uuid;
BEGIN
  FOR o IN
    SELECT pv.product_id, so.wholesaler_id,
           row_number() OVER (PARTITION BY pv.product_id ORDER BY sum(so.stock_qty) DESC, so.wholesaler_id) AS rank
    FROM supplier_offers so JOIN product_variants pv ON pv.id = so.variant_id
    GROUP BY pv.product_id, so.wholesaler_id
    ORDER BY rank DESC
  LOOP
    IF o.rank = 1 THEN
      UPDATE products SET wholesaler_id = o.wholesaler_id WHERE id = o.product_id;
      UPDATE product_variants pv SET stock_qty = COALESCE((SELECT so.stock_qty FROM supplier_offers so
        WHERE so.variant_id = pv.id AND so.wholesaler_id = o.wholesaler_id AND so.is_active), 0)
        WHERE pv.product_id = o.product_id;
    ELSE
      INSERT INTO products (wholesaler_id, category_id, brand_id, name, description, part_number, hsn_code, gst_rate_bps, status, status_reason)
        SELECT o.wholesaler_id, category_id, brand_id, name, description, part_number, hsn_code, gst_rate_bps, status, status_reason
        FROM products WHERE id = o.product_id RETURNING id INTO new_product;
      INSERT INTO product_images (product_id, object_key, sort_order)
        SELECT new_product, object_key, sort_order FROM product_images WHERE product_id = o.product_id;
      FOR v IN
        SELECT pv.*, so.stock_qty AS offered, so.is_active AS offer_active FROM product_variants pv
        JOIN supplier_offers so ON so.variant_id = pv.id AND so.wholesaler_id = o.wholesaler_id
        WHERE pv.product_id = o.product_id
      LOOP
        INSERT INTO product_variants (product_id, sku, name, mrp_paise, price_paise, min_order_qty, is_active, stock_qty)
          VALUES (new_product, v.sku, v.name, v.mrp_paise, v.price_paise, v.min_order_qty, v.is_active, CASE WHEN v.offer_active THEN v.offered ELSE 0 END)
          RETURNING id INTO new_variant;
        INSERT INTO price_slabs (variant_id, min_qty, price_paise)
          SELECT new_variant, min_qty, price_paise FROM price_slabs WHERE variant_id = v.id;
      END LOOP;
    END IF;
  END LOOP;
END $$;
