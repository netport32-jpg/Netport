-- Plan changes without lost days: upgrades apply now (prorated), downgrades start when the
-- current period ends. Also brings the drizzle snapshot back in line with the hand-written
-- migrations 0004–0009 (snapshot only; no DDL beyond the statements below).

ALTER TABLE "invoices" ADD COLUMN IF NOT EXISTS "change_mode" text;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD COLUMN IF NOT EXISTS "scheduled_plan_id" uuid;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD COLUMN IF NOT EXISTS "scheduled_plan_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD COLUMN IF NOT EXISTS "scheduled_invoice_id" uuid;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_scheduled_plan_id_plans_id_fk"
    FOREIGN KEY ("scheduled_plan_id") REFERENCES "public"."plans"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "subscriptions_scheduled_idx" ON "subscriptions" USING btree ("scheduled_plan_at") WHERE "subscriptions"."scheduled_plan_id" is not null;
