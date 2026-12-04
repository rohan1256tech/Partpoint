ALTER TABLE "orders" ADD COLUMN "delivery_earning_paise" bigint;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "failed_logins" smallint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "failed_logins_reset_at" timestamp with time zone;