-- Message templates, notification prefs, campaign offer rules, invoice offer attachment.
SELECT set_config('app.bypass_rls', 'on', false);
--> statement-breakpoint

ALTER TABLE "tenant_settings" ADD COLUMN IF NOT EXISTS "notification_prefs" jsonb DEFAULT '{"enableSmsRenewals":true,"enableInApp":true,"channelOrder":["in_app","sms"]}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "tenant_settings" ADD COLUMN IF NOT EXISTS "at_username" text;--> statement-breakpoint
ALTER TABLE "tenant_settings" ADD COLUMN IF NOT EXISTS "at_api_key_enc" text;--> statement-breakpoint

ALTER TABLE "broadcasts" ADD COLUMN IF NOT EXISTS "template_id" uuid;--> statement-breakpoint

ALTER TABLE "campaigns" ADD COLUMN IF NOT EXISTS "offer_rules" jsonb;--> statement-breakpoint

ALTER TABLE "invoices" ADD COLUMN IF NOT EXISTS "campaign_id" uuid;--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN IF NOT EXISTS "offer_extra_days" integer DEFAULT 0 NOT NULL;--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "message_templates" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
  "event_key" text NOT NULL,
  "channel" text NOT NULL,
  "body" text NOT NULL,
  "active" boolean DEFAULT true NOT NULL,
  "created_at" timestamptz DEFAULT now() NOT NULL,
  "updated_at" timestamptz DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "message_templates_tenant_event_channel_uq" ON "message_templates" ("tenant_id", "event_key", "channel");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "message_templates_tenant_idx" ON "message_templates" ("tenant_id");--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS "campaign_events_offer_notified_uq"
  ON "campaign_events" ("tenant_id", "campaign_id", "customer_id")
  WHERE event = 'offer_notified';--> statement-breakpoint

ALTER TABLE "message_templates" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "message_templates" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
DROP POLICY IF EXISTS tenant_isolation ON "message_templates";--> statement-breakpoint
CREATE POLICY tenant_isolation ON "message_templates"
  USING (app_rls_bypass() OR tenant_id = app_current_tenant())
  WITH CHECK (app_rls_bypass() OR tenant_id = app_current_tenant());--> statement-breakpoint

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'netport_app') THEN
    EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON message_templates TO netport_app';
  END IF;
END $$;
