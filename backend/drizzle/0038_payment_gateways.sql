-- Online payment methods an ISP can turn on (Paystack, Flutterwave, PayPal, Pesapal, Stripe).
SELECT set_config('app.bypass_rls','on',false);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "payment_gateways" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL REFERENCES "tenants"("id") ON DELETE cascade,
  "provider" text NOT NULL,
  "enabled" boolean NOT NULL DEFAULT true,
  "label" text,
  "config" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "secrets_enc" text NOT NULL,
  "secrets_hint" text,
  "webhook_token" text NOT NULL,
  "sort" integer NOT NULL DEFAULT 0,
  "last_checked_at" timestamp with time zone,
  "last_error" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "payment_gateways_provider_ck" CHECK ("provider" IN ('paystack','flutterwave','paypal','pesapal','stripe'))
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "payment_gateways_tenant_provider_uq" ON "payment_gateways" ("tenant_id","provider");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "payment_gateways_webhook_token_uq" ON "payment_gateways" ("webhook_token");--> statement-breakpoint
DO $$
BEGIN
  ALTER TABLE payment_gateways ENABLE ROW LEVEL SECURITY;
  ALTER TABLE payment_gateways FORCE ROW LEVEL SECURITY;
  DROP POLICY IF EXISTS tenant_isolation ON payment_gateways;
  CREATE POLICY tenant_isolation ON payment_gateways USING (app_rls_bypass() OR tenant_id = app_current_tenant()) WITH CHECK (app_rls_bypass() OR tenant_id = app_current_tenant());
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'netport_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON payment_gateways TO netport_app;
  END IF;
END $$;
--> statement-breakpoint
ALTER TABLE "payment_gateways" DROP CONSTRAINT IF EXISTS "payment_gateways_provider_ck";--> statement-breakpoint
ALTER TABLE "payment_gateways" ADD CONSTRAINT "payment_gateways_provider_ck" CHECK ("provider" IN ('paystack','flutterwave','paypal','pesapal','stripe','dpo'));--> statement-breakpoint
-- Ways to pay outside the app (Airtel Money, bank paybills, remittance, crypto, cash…): details shown to customers, who then submit their reference for staff to match.
CREATE TABLE IF NOT EXISTS "offline_pay_methods" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL REFERENCES "tenants"("id") ON DELETE cascade,
  "kind" text NOT NULL,
  "label" text NOT NULL,
  "number" text NOT NULL,
  "account_name" text,
  "reference" text,
  "instructions" text,
  "enabled" boolean NOT NULL DEFAULT true,
  "sort" integer NOT NULL DEFAULT 0,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "offline_pay_methods_tenant_idx" ON "offline_pay_methods" ("tenant_id","sort");--> statement-breakpoint
DO $$
BEGIN
  ALTER TABLE offline_pay_methods ENABLE ROW LEVEL SECURITY;
  ALTER TABLE offline_pay_methods FORCE ROW LEVEL SECURITY;
  DROP POLICY IF EXISTS tenant_isolation ON offline_pay_methods;
  CREATE POLICY tenant_isolation ON offline_pay_methods USING (app_rls_bypass() OR tenant_id = app_current_tenant()) WITH CHECK (app_rls_bypass() OR tenant_id = app_current_tenant());
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'netport_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON offline_pay_methods TO netport_app;
  END IF;
END $$;
