-- ISP brand fonts, and the ISP's own terms of service and privacy policy with optional acceptance.
SELECT set_config('app.bypass_rls','on',false);--> statement-breakpoint
ALTER TABLE "tenant_branding" ADD COLUMN IF NOT EXISTS "font_heading" text;--> statement-breakpoint
ALTER TABLE "tenant_branding" ADD COLUMN IF NOT EXISTS "font_body" text;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "tenant_legal" (
  "tenant_id" uuid PRIMARY KEY NOT NULL REFERENCES "tenants"("id") ON DELETE cascade,
  "terms" text,
  "privacy" text,
  "version" integer DEFAULT 0 NOT NULL,
  "require_acceptance" boolean DEFAULT false NOT NULL,
  "published_at" timestamp with time zone,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "tenant_legal_size_ck" CHECK (coalesce(length(terms), 0) <= 60000 and coalesce(length(privacy), 0) <= 60000)
);--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN IF NOT EXISTS "terms_version_accepted" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN IF NOT EXISTS "terms_accepted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "tenant_legal" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "tenant_legal" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
DROP POLICY IF EXISTS tenant_isolation ON "tenant_legal";--> statement-breakpoint
CREATE POLICY tenant_isolation ON "tenant_legal" USING (app_rls_bypass() OR tenant_id = app_current_tenant()) WITH CHECK (app_rls_bypass() OR tenant_id = app_current_tenant());--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'netport_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "tenant_legal" TO netport_app;
  END IF;
END $$;
