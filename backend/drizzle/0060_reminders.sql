-- Reminder days and quiet hours chosen by the ISP, and who already heard about which outage.
-- Only adds: the version before this one keeps working. The defaults are the days used until now.
SELECT set_config('app.bypass_rls', 'on', false);--> statement-breakpoint
ALTER TABLE "tenant_settings" ADD COLUMN IF NOT EXISTS "reminder_prefs" jsonb NOT NULL DEFAULT '{"before":[3,1],"after":[],"quiet":true,"quietFrom":20,"quietTo":7}'::jsonb;--> statement-breakpoint
ALTER TABLE "incidents" ADD COLUMN IF NOT EXISTS "notified_eta" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "incident_affected" ADD COLUMN IF NOT EXISTS "told_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "incident_affected" ADD COLUMN IF NOT EXISTS "told_sms" boolean NOT NULL DEFAULT false;--> statement-breakpoint
ALTER TABLE "incident_affected" ADD COLUMN IF NOT EXISTS "restored_at" timestamp with time zone;--> statement-breakpoint
SELECT set_config('app.bypass_rls', '', false);
