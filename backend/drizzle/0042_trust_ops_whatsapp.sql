-- Restore and erase deleted customers, KYC fields, subscriber pause, pinned menu shortcuts,
-- NetPort team roles, IP address pools, feedback from ISPs to NetPort, WhatsApp templates and
-- the welcome menu, and custom deals (end dates, private plan names, visible terms).
SELECT set_config('app.bypass_rls','on',false);--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN IF NOT EXISTS "id_type" text;--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN IF NOT EXISTS "id_number_enc" text;--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN IF NOT EXISTS "id_number_last4" text;--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN IF NOT EXISTS "kyc_verified_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN IF NOT EXISTS "kyc_verified_by_id" uuid;--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN IF NOT EXISTS "erased_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "customers_deleted_idx" ON "customers" ("tenant_id", "deleted_at") WHERE "deleted_at" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD COLUMN IF NOT EXISTS "paused_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD COLUMN IF NOT EXISTS "paused_until" timestamp with time zone;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "subscriptions_paused_idx" ON "subscriptions" ("paused_until") WHERE "status" = 'paused';--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "subscription_pauses" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
  "subscription_id" uuid NOT NULL REFERENCES "subscriptions"("id") ON DELETE CASCADE,
  "customer_id" uuid NOT NULL REFERENCES "customers"("id") ON DELETE CASCADE,
  "started_at" timestamp with time zone NOT NULL,
  "planned_until" timestamp with time zone NOT NULL,
  "ended_at" timestamp with time zone,
  "ended_by" text,
  "requested_by" text NOT NULL,
  "requested_by_id" uuid,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "subscription_pauses_customer_idx" ON "subscription_pauses" ("tenant_id", "customer_id", "started_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "subscription_pauses_subscription_idx" ON "subscription_pauses" ("subscription_id");--> statement-breakpoint
ALTER TABLE "staff_users" ADD COLUMN IF NOT EXISTS "nav_pins" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "platform_users" ADD COLUMN IF NOT EXISTS "role" text DEFAULT 'owner' NOT NULL;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "platform_users" ADD CONSTRAINT "platform_users_role_chk" CHECK ("role" IN ('owner','finance','support','viewer'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ip_pools" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
  "name" text NOT NULL,
  "cidr" text NOT NULL,
  "gateway" text,
  "purpose" text DEFAULT 'customer_static' NOT NULL,
  "site_id" uuid REFERENCES "sites"("id") ON DELETE SET NULL,
  "reserved" text[] DEFAULT '{}'::text[] NOT NULL,
  "notes" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ip_pools_tenant_idx" ON "ip_pools" ("tenant_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "service_accounts_framed_ip_idx" ON "service_accounts" ("tenant_id", "framed_ip") WHERE "framed_ip" IS NOT NULL;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "platform_feedback" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
  "staff_id" uuid,
  "staff_name" text NOT NULL,
  "kind" text NOT NULL,
  "area" text NOT NULL,
  "title" text NOT NULL,
  "body" text NOT NULL,
  "page" text,
  "status" text DEFAULT 'new' NOT NULL,
  "reply" text,
  "replied_at" timestamp with time zone,
  "replied_by_name" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "platform_feedback_tenant_idx" ON "platform_feedback" ("tenant_id", "created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "platform_feedback_status_idx" ON "platform_feedback" ("status", "created_at");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "whatsapp_templates" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
  "event_key" text NOT NULL,
  "name" text NOT NULL,
  "language" text NOT NULL,
  "category" text DEFAULT 'UTILITY' NOT NULL,
  "body" text NOT NULL,
  "params" text[] DEFAULT '{}'::text[] NOT NULL,
  "status" text DEFAULT 'draft' NOT NULL,
  "provider_ref" text,
  "rejection_reason" text,
  "submitted_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "whatsapp_templates_tenant_event_lang_uq" ON "whatsapp_templates" ("tenant_id", "event_key", "language");--> statement-breakpoint
ALTER TABLE "assistant_settings" ADD COLUMN IF NOT EXISTS "welcome_menu" jsonb DEFAULT '{"enabled":false,"greeting":"","items":[]}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN IF NOT EXISTS "billing_override_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN IF NOT EXISTS "custom_plan_name" text;--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN IF NOT EXISTS "custom_terms" text;--> statement-breakpoint
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['subscription_pauses','ip_pools','platform_feedback','whatsapp_templates'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (app_rls_bypass() OR tenant_id = app_current_tenant()) WITH CHECK (app_rls_bypass() OR tenant_id = app_current_tenant())', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'netport_app') THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO netport_app', t);
    END IF;
  END LOOP;
END $$;
