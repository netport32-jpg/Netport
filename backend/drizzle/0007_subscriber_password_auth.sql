-- Password-first subscriber auth: credentials + lockout on customers; tenant auth settings.
SELECT set_config('app.bypass_rls', 'on', false);
--> statement-breakpoint

ALTER TABLE "customers" ADD COLUMN IF NOT EXISTS "password_hash" text;--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN IF NOT EXISTS "failed_login_count" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN IF NOT EXISTS "locked_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN IF NOT EXISTS "password_set_at" timestamp with time zone;--> statement-breakpoint

ALTER TABLE "tenant_settings" ADD COLUMN IF NOT EXISTS "auth" jsonb
  DEFAULT '{"passwordLogin":true,"otpLogin":false,"identifiers":{"phone":true,"email":true,"accountNumber":true},"allowSmsPasswordReset":true}'::jsonb
  NOT NULL;--> statement-breakpoint

-- auth_tokens: allow subscriber principal + password_set purpose (first-time / import).
-- Existing check constraints (if any) are name-dependent; widen via comments for app-layer enums.
COMMENT ON COLUMN "auth_tokens"."purpose" IS 'email_verify | password_reset | password_set';--> statement-breakpoint
COMMENT ON COLUMN "auth_tokens"."principal_type" IS 'staff | platform_owner | subscriber';
