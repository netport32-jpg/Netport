-- ISP → NetPort SaaS owner billing: platform receiving methods, payment claims/STK,
-- plan change deferral, optional included SMS on catalogue plans.

ALTER TABLE "platform_plans" ADD COLUMN IF NOT EXISTS "included_sms_segments" integer DEFAULT 0 NOT NULL;--> statement-breakpoint

ALTER TABLE "tenants" ADD COLUMN IF NOT EXISTS "pending_plan_tier" text;--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN IF NOT EXISTS "billing_period_end" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN IF NOT EXISTS "suspended_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN IF NOT EXISTS "scheduled_purge_at" timestamp with time zone;--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "platform_receiving_settings" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "mpesa_enabled" boolean DEFAULT false NOT NULL,
  "mpesa_instrument" text DEFAULT 'till' NOT NULL,
  "mpesa_shortcode" text,
  "mpesa_till_number" text,
  "mpesa_account_label" text,
  "collection_mode" text DEFAULT 'instructions_only' NOT NULL,
  "credential_mode" text DEFAULT 'platform_app' NOT NULL,
  "environment" text DEFAULT 'sandbox' NOT NULL,
  "consumer_key_enc" text,
  "consumer_key_last4" text,
  "consumer_secret_enc" text,
  "passkey_enc" text,
  "passkey_last4" text,
  "webhook_token" text NOT NULL,
  "bank_enabled" boolean DEFAULT false NOT NULL,
  "bank_name" text,
  "bank_account_name" text,
  "bank_account_number" text,
  "bank_branch" text,
  "instructions_note" text,
  "default_sms_kes_per_segment" integer DEFAULT 1 NOT NULL,
  "suspend_after_days" integer DEFAULT 0 NOT NULL,
  "suspension_grace_days" integer DEFAULT 14 NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint

-- Idempotent adds if table already existed from a partial apply
ALTER TABLE "platform_receiving_settings" ADD COLUMN IF NOT EXISTS "suspend_after_days" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "platform_receiving_settings" ADD COLUMN IF NOT EXISTS "suspension_grace_days" integer DEFAULT 14 NOT NULL;--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS "platform_receiving_settings_singleton_uq"
  ON "platform_receiving_settings" ((true));--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "platform_payments" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL REFERENCES "tenants"("id") ON DELETE cascade,
  "kind" text NOT NULL,
  "invoice_id" uuid REFERENCES "platform_invoices"("id") ON DELETE set null,
  "status" text DEFAULT 'pending_approval' NOT NULL,
  "method" text NOT NULL,
  "provider" text NOT NULL,
  "amount_kes" integer NOT NULL,
  "segments" integer,
  "provider_receipt" text,
  "checkout_request_id" text,
  "merchant_request_id" text,
  "phone" text,
  "note" text,
  "submitted_by_staff_id" uuid,
  "approved_by_platform_user_id" uuid,
  "paid_at" timestamp with time zone,
  "raw" jsonb,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "platform_payments_tenant_idx" ON "platform_payments" ("tenant_id", "created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "platform_payments_status_idx" ON "platform_payments" ("status", "created_at");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "platform_payments_receipt_uq"
  ON "platform_payments" ("provider", "provider_receipt")
  WHERE "provider_receipt" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "platform_payments_checkout_uq"
  ON "platform_payments" ("checkout_request_id")
  WHERE "checkout_request_id" IS NOT NULL;--> statement-breakpoint

-- RLS: platform_receiving_settings = platform-only; platform_payments = tenant-scoped.
ALTER TABLE "platform_receiving_settings" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "platform_receiving_settings" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
DROP POLICY IF EXISTS platform_only ON "platform_receiving_settings";--> statement-breakpoint
CREATE POLICY platform_only ON "platform_receiving_settings"
  USING (app_rls_bypass()) WITH CHECK (app_rls_bypass());--> statement-breakpoint

ALTER TABLE "platform_payments" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "platform_payments" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
DROP POLICY IF EXISTS tenant_isolation ON "platform_payments";--> statement-breakpoint
CREATE POLICY tenant_isolation ON "platform_payments"
  USING (app_rls_bypass() OR tenant_id = app_current_tenant())
  WITH CHECK (app_rls_bypass() OR tenant_id = app_current_tenant());--> statement-breakpoint

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'netport_app') THEN
    EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON platform_receiving_settings TO netport_app';
    EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON platform_payments TO netport_app';
  END IF;
END $$;
