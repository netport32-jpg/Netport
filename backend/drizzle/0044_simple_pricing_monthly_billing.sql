-- One plan with every feature: 3% of hotspot sales + KES 25 per active PPPoE customer, KES 500
-- monthly minimum. Each ISP is billed on its own date, a month at a time, after using it.
SELECT set_config('app.bypass_rls','on',false);--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN IF NOT EXISTS "billed_through" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "platform_invoices" ADD COLUMN IF NOT EXISTS "reminder_stage" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
UPDATE "platform_plans" SET "name" = 'NetPort', "billing_model" = 'active_plus_hotspot', "price_kes" = 25, "percent_bps" = 300, "minimum_kes" = 500,
  "volume_from" = NULL, "volume_rate_kes" = NULL, "customer_cap" = 1000000, "router_limit" = NULL, "staff_limit" = NULL, "site_limit" = NULL,
  "feature_keys" = ARRAY['hotspot','resellers','outage_credits','whatsapp','ai_agent','android_app','custom_domain','white_label'],
  "features" = '["Every feature included","No limit on customers, routers or staff","Billed monthly for what you used"]'::jsonb, "is_active" = true
  WHERE "id" = 'starter';--> statement-breakpoint
UPDATE "platform_plans" SET "name" = 'Custom', "billing_model" = 'active_plus_hotspot', "price_kes" = 25, "percent_bps" = 300, "minimum_kes" = 500,
  "volume_from" = NULL, "volume_rate_kes" = NULL, "customer_cap" = 1000000, "router_limit" = NULL, "staff_limit" = NULL, "site_limit" = NULL,
  "feature_keys" = ARRAY['hotspot','resellers','outage_credits','whatsapp','ai_agent','android_app','custom_domain','white_label'],
  "features" = '["Every feature included","Prices agreed with NetPort"]'::jsonb, "is_active" = false
  WHERE "id" = 'enterprise';--> statement-breakpoint
UPDATE "platform_plans" SET "is_active" = false WHERE "id" IN ('growth','scale');--> statement-breakpoint
UPDATE "tenants" SET "plan_tier" = 'starter' WHERE "plan_tier" IN ('growth','scale');--> statement-breakpoint
UPDATE "tenants" SET "pending_plan_tier" = NULL WHERE "pending_plan_tier" IS NOT NULL;--> statement-breakpoint
-- Months before this change are not billed at the new prices.
UPDATE "tenants" SET "billed_through" = now() WHERE "trial_ends_at" IS NULL OR "trial_ends_at" < now();--> statement-breakpoint
ALTER TABLE "platform_receiving_settings" ALTER COLUMN "suspend_after_days" SET DEFAULT 3;--> statement-breakpoint
ALTER TABLE "platform_receiving_settings" ALTER COLUMN "suspension_grace_days" SET DEFAULT 30;--> statement-breakpoint
ALTER TABLE "platform_receiving_settings" ALTER COLUMN "invoice_review" SET DEFAULT false;--> statement-breakpoint
UPDATE "platform_receiving_settings" SET "suspend_after_days" = 3 WHERE "suspend_after_days" < 3;--> statement-breakpoint
UPDATE "platform_receiving_settings" SET "suspension_grace_days" = 30, "invoice_review" = false;--> statement-breakpoint
SELECT set_config('app.bypass_rls','',false);
