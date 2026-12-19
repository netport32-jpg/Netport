-- Prepaid ISP SMS credits + delivery logs.
SELECT set_config('app.bypass_rls', 'on', false);
--> statement-breakpoint

-- New tenants: SMS renewals off until wallet funded (existing prefs unchanged).
ALTER TABLE "tenant_settings"
  ALTER COLUMN "notification_prefs"
  SET DEFAULT '{"enableSmsRenewals":false,"enableInApp":true,"channelOrder":["in_app","sms"]}'::jsonb;
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "tenant_message_balances" (
  "tenant_id" uuid PRIMARY KEY NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
  "balance_segments" integer DEFAULT 0 NOT NULL,
  "low_threshold" integer DEFAULT 100 NOT NULL,
  "price_kes_per_segment" integer DEFAULT 1 NOT NULL,
  "low_alert_sent_at" timestamptz,
  "updated_at" timestamptz DEFAULT now() NOT NULL
);--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "tenant_message_ledger" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
  "direction" text NOT NULL,
  "reason" text NOT NULL,
  "segments" integer NOT NULL,
  "kes_amount" integer DEFAULT 0 NOT NULL,
  "balance_after" integer NOT NULL,
  "ref_type" text,
  "ref_id" uuid,
  "note" text,
  "created_by_id" uuid,
  "created_at" timestamptz DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "tenant_message_ledger_tenant_idx" ON "tenant_message_ledger" ("tenant_id", "created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "tenant_message_ledger_ref_idx" ON "tenant_message_ledger" ("ref_type", "ref_id");--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "message_delivery_logs" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid REFERENCES "tenants"("id") ON DELETE CASCADE,
  "channel" text NOT NULL,
  "message_class" text DEFAULT 'other' NOT NULL,
  "to_masked" text NOT NULL,
  "segments" integer DEFAULT 0 NOT NULL,
  "status" text NOT NULL,
  "provider" text,
  "provider_message_id" text,
  "error" text,
  "related_type" text,
  "related_id" uuid,
  "ledger_id" uuid REFERENCES "tenant_message_ledger"("id") ON DELETE SET NULL,
  "created_at" timestamptz DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "message_delivery_logs_tenant_idx" ON "message_delivery_logs" ("tenant_id", "created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "message_delivery_logs_status_idx" ON "message_delivery_logs" ("tenant_id", "status");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "message_delivery_logs_provider_uq"
  ON "message_delivery_logs" ("provider", "provider_message_id")
  WHERE "provider_message_id" IS NOT NULL;--> statement-breakpoint

-- Seed zero balances for existing tenants.
INSERT INTO "tenant_message_balances" ("tenant_id")
SELECT "id" FROM "tenants"
ON CONFLICT ("tenant_id") DO NOTHING;--> statement-breakpoint

ALTER TABLE "tenant_message_balances" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "tenant_message_balances" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
DROP POLICY IF EXISTS tenant_isolation ON "tenant_message_balances";--> statement-breakpoint
CREATE POLICY tenant_isolation ON "tenant_message_balances"
  USING (app_rls_bypass() OR tenant_id = app_current_tenant())
  WITH CHECK (app_rls_bypass() OR tenant_id = app_current_tenant());--> statement-breakpoint

ALTER TABLE "tenant_message_ledger" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "tenant_message_ledger" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
DROP POLICY IF EXISTS tenant_isolation ON "tenant_message_ledger";--> statement-breakpoint
CREATE POLICY tenant_isolation ON "tenant_message_ledger"
  USING (app_rls_bypass() OR tenant_id = app_current_tenant())
  WITH CHECK (app_rls_bypass() OR tenant_id = app_current_tenant());--> statement-breakpoint

ALTER TABLE "message_delivery_logs" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "message_delivery_logs" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
DROP POLICY IF EXISTS tenant_isolation ON "message_delivery_logs";--> statement-breakpoint
CREATE POLICY tenant_isolation ON "message_delivery_logs"
  USING (app_rls_bypass() OR tenant_id IS NULL OR tenant_id = app_current_tenant())
  WITH CHECK (app_rls_bypass() OR tenant_id IS NULL OR tenant_id = app_current_tenant());--> statement-breakpoint

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'netport_app') THEN
    EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON tenant_message_balances TO netport_app';
    EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON tenant_message_ledger TO netport_app';
    EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON message_delivery_logs TO netport_app';
  END IF;
END $$;
