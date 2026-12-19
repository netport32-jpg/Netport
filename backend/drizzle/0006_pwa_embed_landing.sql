-- Custom broadcast templates, landing fields, logo storage key.
SELECT set_config('app.bypass_rls', 'on', false);
--> statement-breakpoint

ALTER TABLE "message_templates" ADD COLUMN IF NOT EXISTS "name" text;--> statement-breakpoint

-- Allow many custom broadcast templates per tenant/channel; keep uniqueness for system events.
DROP INDEX IF EXISTS "message_templates_tenant_event_channel_uq";--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "message_templates_tenant_event_channel_uq"
  ON "message_templates" ("tenant_id", "event_key", "channel")
  WHERE "event_key" <> 'broadcast';--> statement-breakpoint

ALTER TABLE "tenant_branding" ADD COLUMN IF NOT EXISTS "logo_key" text;--> statement-breakpoint
ALTER TABLE "tenant_branding" ADD COLUMN IF NOT EXISTS "landing_headline" text;--> statement-breakpoint
ALTER TABLE "tenant_branding" ADD COLUMN IF NOT EXISTS "landing_cta_label" text;--> statement-breakpoint
ALTER TABLE "tenant_branding" ADD COLUMN IF NOT EXISTS "landing_cta_url" text;--> statement-breakpoint
