-- Flexible SaaS billing models for NetPort → ISP invoices (KES).
-- percent_of_collections is a separately invoiced SaaS fee; subscriber M-Pesa still settles to the ISP Paybill/Till.

ALTER TABLE "platform_plans" ADD COLUMN "billing_model" text DEFAULT 'flat_monthly' NOT NULL;--> statement-breakpoint
ALTER TABLE "platform_plans" ADD COLUMN "percent_bps" integer DEFAULT 0 NOT NULL;--> statement-breakpoint

ALTER TABLE "tenants" ADD COLUMN "billing_model_override" text;--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN "billing_rate_kes_override" integer;--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN "billing_percent_bps_override" integer;--> statement-breakpoint

ALTER TABLE "platform_invoices" ADD COLUMN "billing_model" text;--> statement-breakpoint
ALTER TABLE "platform_invoices" ADD COLUMN "billing_basis" jsonb;--> statement-breakpoint

UPDATE "platform_plans" SET "billing_model" = 'flat_monthly', "percent_bps" = 0 WHERE "billing_model" IS NULL OR "billing_model" = 'flat_monthly';
