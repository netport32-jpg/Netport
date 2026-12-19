-- Custom hostnames for white-label ISP portals (portal.acmeisp.co.ke → tenant).
-- Hostname is globally unique. Status: pending (DNS not yet verified) | active | failed.

CREATE TABLE "custom_domains" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL,
  "hostname" text NOT NULL,
  "status" text NOT NULL DEFAULT 'pending',
  "verified_at" timestamp with time zone,
  "last_check_at" timestamp with time zone,
  "last_error" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "custom_domains" ADD CONSTRAINT "custom_domains_tenant_id_tenants_id_fk"
  FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX "custom_domains_hostname_uq" ON "custom_domains" (lower("hostname"));
--> statement-breakpoint
CREATE INDEX "custom_domains_tenant_idx" ON "custom_domains" ("tenant_id");
--> statement-breakpoint

-- RLS (same pattern as other tenant-scoped tables)
ALTER TABLE custom_domains ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE custom_domains FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
DROP POLICY IF EXISTS tenant_isolation ON custom_domains;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON custom_domains
  USING (app_rls_bypass() OR tenant_id = app_current_tenant())
  WITH CHECK (app_rls_bypass() OR tenant_id = app_current_tenant());
--> statement-breakpoint

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'netport_app') THEN
    EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON custom_domains TO netport_app';
  END IF;
END $$;
