ALTER TABLE "sessions" ADD COLUMN "approved_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "username" text;--> statement-breakpoint
CREATE UNIQUE INDEX "users_username_uq" ON "users" USING btree ("username");--> statement-breakpoint
-- Sign-ins from before this change stay signed in.
UPDATE "sessions" SET "approved_at" = "created_at";
