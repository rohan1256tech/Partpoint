CREATE TYPE "public"."replacement_status" AS ENUM('requested', 'approved', 'rejected', 'completed', 'cancelled');--> statement-breakpoint
CREATE TABLE "replacement_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"order_id" uuid NOT NULL,
	"retailer_id" uuid NOT NULL,
	"wholesaler_id" uuid NOT NULL,
	"status" "replacement_status" DEFAULT 'requested' NOT NULL,
	"items" jsonb NOT NULL,
	"reason" text NOT NULL,
	"photo_keys" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"decision_note" text,
	"decided_by" uuid,
	"decided_at" timestamp with time zone,
	"replacement_order_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "categories" ADD COLUMN "deleted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "replacement_for_id" uuid;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "deleted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "replacement_requests" ADD CONSTRAINT "replacement_requests_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "replacement_requests" ADD CONSTRAINT "replacement_requests_retailer_id_users_id_fk" FOREIGN KEY ("retailer_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "replacement_requests" ADD CONSTRAINT "replacement_requests_wholesaler_id_users_id_fk" FOREIGN KEY ("wholesaler_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "replacement_requests" ADD CONSTRAINT "replacement_requests_decided_by_users_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "replacement_requests" ADD CONSTRAINT "replacement_requests_replacement_order_id_orders_id_fk" FOREIGN KEY ("replacement_order_id") REFERENCES "public"."orders"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "replacement_requests_order_idx" ON "replacement_requests" USING btree ("order_id");--> statement-breakpoint
CREATE INDEX "replacement_requests_wholesaler_idx" ON "replacement_requests" USING btree ("wholesaler_id","created_at");--> statement-breakpoint
CREATE INDEX "replacement_requests_retailer_idx" ON "replacement_requests" USING btree ("retailer_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "replacement_requests_open_uq" ON "replacement_requests" USING btree ("order_id") WHERE "replacement_requests"."status" IN ('requested', 'approved');--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_replacement_for_id_orders_id_fk" FOREIGN KEY ("replacement_for_id") REFERENCES "public"."orders"("id") ON DELETE no action ON UPDATE no action;