-- The ISP's message balance becomes money (cents of KES). balance_segments stays and is kept in step,
-- so the server version that still counts SMS keeps working while this is released, and after going back.
SELECT set_config('app.bypass_rls', 'on', false);--> statement-breakpoint
ALTER TABLE "tenant_message_balances" ADD COLUMN IF NOT EXISTS "balance_cents" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
-- The balance_segments that balance_cents already includes. A difference was made by the old version.
ALTER TABLE "tenant_message_balances" ADD COLUMN IF NOT EXISTS "converted_segments" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "tenant_message_balances" ADD COLUMN IF NOT EXISTS "low_threshold_cents" bigint DEFAULT 6000 NOT NULL;--> statement-breakpoint
ALTER TABLE "tenant_message_ledger" ADD COLUMN IF NOT EXISTS "amount_cents" bigint;--> statement-breakpoint
ALTER TABLE "tenant_message_ledger" ADD COLUMN IF NOT EXISTS "balance_after_cents" bigint;--> statement-breakpoint
ALTER TABLE "tenant_message_ledger" ADD COLUMN IF NOT EXISTS "price_cents" integer;--> statement-breakpoint
ALTER TABLE "platform_payments" ADD COLUMN IF NOT EXISTS "credit_cents" bigint;--> statement-breakpoint
-- Every SMS becomes money at that ISP's own price; part of a cent is rounded up for the ISP.
UPDATE "tenant_message_balances" SET
  "balance_cents" = ceil("balance_segments" * "price_kes_per_segment"::numeric * 100),
  "low_threshold_cents" = ceil("low_threshold" * "price_kes_per_segment"::numeric * 100),
  "converted_segments" = "balance_segments"
WHERE "converted_segments" = 0 AND "balance_cents" = 0;--> statement-breakpoint
INSERT INTO "tenant_message_ledger" ("tenant_id", "direction", "reason", "segments", "kes_amount", "balance_after", "amount_cents", "balance_after_cents", "price_cents", "note")
SELECT b."tenant_id", 'credit', 'conversion', b."balance_segments", b."balance_cents" / 100.0, b."balance_segments", b."balance_cents", b."balance_cents",
  floor(b."price_kes_per_segment"::numeric * 100), 'Balance changed from SMS to shillings'
FROM "tenant_message_balances" b
WHERE b."balance_segments" <> 0
  AND NOT EXISTS (SELECT 1 FROM "tenant_message_ledger" l WHERE l."tenant_id" = b."tenant_id" AND l."reason" = 'conversion');--> statement-breakpoint
-- A charge is given back once at most.
CREATE UNIQUE INDEX IF NOT EXISTS "tenant_message_ledger_refund_uq" ON "tenant_message_ledger" USING btree ("ref_id") WHERE reason = 'refund' AND ref_type = 'sms_charge';--> statement-breakpoint
ALTER TABLE "message_delivery_logs" ADD COLUMN IF NOT EXISTS "customer_id" uuid;--> statement-breakpoint
ALTER TABLE "message_delivery_logs" ADD COLUMN IF NOT EXISTS "body_enc" text;--> statement-breakpoint
ALTER TABLE "message_delivery_logs" ADD COLUMN IF NOT EXISTS "body_hidden" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "message_delivery_logs" ADD COLUMN IF NOT EXISTS "charged_cents" integer;--> statement-breakpoint
ALTER TABLE "message_delivery_logs" ADD COLUMN IF NOT EXISTS "resend_of_id" uuid;--> statement-breakpoint
ALTER TABLE "message_delivery_logs" ADD COLUMN IF NOT EXISTS "resent_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "message_delivery_logs" ADD COLUMN IF NOT EXISTS "platform_gateway_id" uuid;--> statement-breakpoint
ALTER TABLE "message_delivery_logs" ADD COLUMN IF NOT EXISTS "check_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "message_delivery_logs" ADD COLUMN IF NOT EXISTS "checks" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "message_delivery_logs" ADD CONSTRAINT "message_delivery_logs_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE set null;
EXCEPTION WHEN duplicate_object THEN null; END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "message_delivery_logs" ADD CONSTRAINT "message_delivery_logs_resend_of_id_message_delivery_logs_id_fk" FOREIGN KEY ("resend_of_id") REFERENCES "message_delivery_logs"("id") ON DELETE set null;
EXCEPTION WHEN duplicate_object THEN null; END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "message_delivery_logs" ADD CONSTRAINT "message_delivery_logs_platform_gateway_id_platform_sms_gateways_id_fk" FOREIGN KEY ("platform_gateway_id") REFERENCES "platform_sms_gateways"("id") ON DELETE set null;
EXCEPTION WHEN duplicate_object THEN null; END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "message_delivery_logs_ledger_id_fk_idx" ON "message_delivery_logs" USING btree ("ledger_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "message_delivery_logs_customer_id_fk_idx" ON "message_delivery_logs" USING btree ("customer_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "message_delivery_logs_resend_of_id_fk_idx" ON "message_delivery_logs" USING btree ("resend_of_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "message_delivery_logs_platform_gateway_id_fk_idx" ON "message_delivery_logs" USING btree ("platform_gateway_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "message_delivery_logs_key_idx" ON "message_delivery_logs" USING btree ("tenant_id","message_key","created_at") WHERE message_key IS NOT NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "message_delivery_logs_check_idx" ON "message_delivery_logs" USING btree ("check_at") WHERE check_at IS NOT NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "message_delivery_logs_body_idx" ON "message_delivery_logs" USING btree ("created_at") WHERE body_enc IS NOT NULL;--> statement-breakpoint
-- Messages to customers sent before today are linked where the customer was recorded.
UPDATE "message_delivery_logs" l SET "customer_id" = l."related_id"
FROM "customers" c WHERE l."related_type" = 'customer' AND l."customer_id" IS NULL AND c."id" = l."related_id" AND c."tenant_id" = l."tenant_id";--> statement-breakpoint
-- What is left at NetPort's own SMS providers, as they last told us.
ALTER TABLE "platform_sms_gateways" ADD COLUMN IF NOT EXISTS "stock_sms" double precision;--> statement-breakpoint
ALTER TABLE "platform_sms_gateways" ADD COLUMN IF NOT EXISTS "stock_checked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "platform_sms_gateways" ADD COLUMN IF NOT EXISTS "stock_error" text;--> statement-breakpoint
-- Each ISP chooses when it is told that messages run low: a first level and an optional urgent one.
ALTER TABLE "tenant_message_balances" ADD COLUMN IF NOT EXISTS "urgent_threshold_cents" bigint DEFAULT 3000;--> statement-breakpoint
ALTER TABLE "tenant_message_balances" ADD COLUMN IF NOT EXISTS "warned_stage" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "tenant_message_balances" ADD COLUMN IF NOT EXISTS "warn_staff_ids" uuid[] DEFAULT '{}' NOT NULL;--> statement-breakpoint
ALTER TABLE "tenant_message_balances" ADD COLUMN IF NOT EXISTS "warn_sms" boolean DEFAULT false NOT NULL;--> statement-breakpoint
-- The urgent level starts at half of the first; an ISP already told about its low balance is not told again.
UPDATE "tenant_message_balances" SET
  "urgent_threshold_cents" = "low_threshold_cents" / 2,
  "warned_stage" = CASE WHEN "low_alert_sent_at" IS NOT NULL AND "balance_cents" <= "low_threshold_cents" THEN 1 ELSE 0 END;--> statement-breakpoint
-- The same for NetPort's own stock at each provider.
ALTER TABLE "platform_sms_gateways" ADD COLUMN IF NOT EXISTS "stock_low_sms" integer;--> statement-breakpoint
ALTER TABLE "platform_sms_gateways" ADD COLUMN IF NOT EXISTS "stock_failing_since" timestamp with time zone;--> statement-breakpoint
SELECT set_config('app.bypass_rls', '', false);
