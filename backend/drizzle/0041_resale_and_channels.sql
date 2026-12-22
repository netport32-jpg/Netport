-- Resold SMS below KES 1, our cost per message, NetPort's own SMS providers with failover,
-- buying AI credits, uploads kept in the database, and WhatsApp through 360dialog or Twilio as well as Meta directly.
SELECT set_config('app.bypass_rls','on',false);--> statement-breakpoint
ALTER TABLE "tenant_message_balances" ALTER COLUMN "price_kes_per_segment" TYPE double precision;--> statement-breakpoint
ALTER TABLE "tenant_message_balances" ALTER COLUMN "price_kes_per_segment" SET DEFAULT 0.6;--> statement-breakpoint
-- Everyone still on the old KES 1 default moves to the new KES 0.60 price (a price drop only).
UPDATE "tenant_message_balances" SET "price_kes_per_segment" = 0.6 WHERE "price_kes_per_segment" = 1;--> statement-breakpoint
ALTER TABLE "tenant_message_ledger" ALTER COLUMN "kes_amount" TYPE double precision;--> statement-breakpoint
ALTER TABLE "message_delivery_logs" ADD COLUMN IF NOT EXISTS "cost_kes" double precision;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "platform_sms_gateways" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "provider" text NOT NULL,
  "name" text NOT NULL,
  "priority" integer DEFAULT 100 NOT NULL,
  "enabled" boolean DEFAULT true NOT NULL,
  "cost_kes_per_segment" double precision DEFAULT 0 NOT NULL,
  "sender_id" text,
  "config" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "secrets_enc" text,
  "secrets_hint" text,
  "consecutive_failures" integer DEFAULT 0 NOT NULL,
  "cooldown_until" timestamp with time zone,
  "last_ok_at" timestamp with time zone,
  "last_error" text,
  "last_error_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
ALTER TABLE "platform_sms_gateways" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "platform_sms_gateways" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
DROP POLICY IF EXISTS platform_only ON "platform_sms_gateways";--> statement-breakpoint
CREATE POLICY platform_only ON "platform_sms_gateways" USING (app_rls_bypass()) WITH CHECK (app_rls_bypass());--> statement-breakpoint
ALTER TABLE "whatsapp_connections" ADD COLUMN IF NOT EXISTS "provider" text DEFAULT 'meta' NOT NULL;--> statement-breakpoint
ALTER TABLE "whatsapp_connections" ADD COLUMN IF NOT EXISTS "webhook_token" text;--> statement-breakpoint
ALTER TABLE "whatsapp_connections" ADD COLUMN IF NOT EXISTS "config" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "whatsapp_connections" ALTER COLUMN "waba_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "whatsapp_connections" DROP CONSTRAINT IF EXISTS "whatsapp_connections_provider_ck";--> statement-breakpoint
ALTER TABLE "whatsapp_connections" ADD CONSTRAINT "whatsapp_connections_provider_ck" CHECK (provider in ('meta', 'dialog360', 'twilio'));--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "whatsapp_connections_webhook_token_uq" ON "whatsapp_connections" ("webhook_token") WHERE webhook_token IS NOT NULL;--> statement-breakpoint
-- Uploads without S3: the server's disk is wiped on every deploy, so logos and job photos go here.
CREATE TABLE IF NOT EXISTS "stored_files" (
  "key" text PRIMARY KEY NOT NULL,
  "tenant_id" uuid NOT NULL REFERENCES "tenants"("id") ON DELETE cascade,
  "content_type" text NOT NULL,
  "size" integer NOT NULL,
  "body" bytea NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "stored_files_tenant_idx" ON "stored_files" ("tenant_id");--> statement-breakpoint
DO $$
BEGIN
  ALTER TABLE stored_files ENABLE ROW LEVEL SECURITY;
  ALTER TABLE stored_files FORCE ROW LEVEL SECURITY;
  DROP POLICY IF EXISTS tenant_isolation ON stored_files;
  CREATE POLICY tenant_isolation ON stored_files USING (app_rls_bypass() OR tenant_id = app_current_tenant()) WITH CHECK (app_rls_bypass() OR tenant_id = app_current_tenant());
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'netport_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON platform_sms_gateways TO netport_app;
    GRANT SELECT, INSERT, UPDATE, DELETE ON stored_files TO netport_app;
  END IF;
END $$;
