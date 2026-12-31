-- Which router is speaking: one owner per tunnel key across all ISPs, credentials that can be changed
-- and cancelled, what the hub proved about each request, and what each hub says it holds.
-- Nothing in "nas_devices" changes for existing routers. A key found on two routers is not touched:
-- the router seen last owns it here and the other one is shown in the router report.
SELECT set_config('app.bypass_rls','on',false);--> statement-breakpoint
ALTER TABLE "nas_devices" ADD COLUMN IF NOT EXISTS "blocked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "nas_devices" ADD COLUMN IF NOT EXISTS "needs_new_key" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "router_credentials" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
  "nas_id" uuid REFERENCES "nas_devices"("id") ON DELETE SET NULL,
  "status" text NOT NULL,
  "public_key" text,
  "tunnel_ip" text,
  "radius_secret_enc" text,
  "agent_token_hash" text,
  "created_by_id" uuid,
  "registered_at" timestamp with time zone,
  "proven_at" timestamp with time zone,
  "ends_at" timestamp with time zone,
  "cancelled_at" timestamp with time zone,
  "cancel_reason" text,
  "hubs_confirmed" text[] DEFAULT '{}'::text[] NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "router_credentials_status_chk" CHECK ("status" IN ('waiting','pending','active','retiring','cancelled'))
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "router_credentials_key_uq" ON "router_credentials" ("public_key") WHERE "public_key" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "router_credentials_active_uq" ON "router_credentials" ("nas_id") WHERE "status" = 'active';--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "router_credentials_next_uq" ON "router_credentials" ("nas_id") WHERE "status" IN ('waiting','pending');--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "router_credentials_tenant_idx" ON "router_credentials" ("tenant_id", "nas_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "router_credentials_nas_id_fk_idx" ON "router_credentials" ("nas_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "router_credentials_tunnel_idx" ON "router_credentials" ("tunnel_ip") WHERE "status" IN ('waiting','pending','retiring');--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "router_credentials_agent_idx" ON "router_credentials" ("agent_token_hash") WHERE "agent_token_hash" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "router_onboarding_tokens" ADD COLUMN IF NOT EXISTS "credential_id" uuid REFERENCES "router_credentials"("id") ON DELETE CASCADE;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "router_onboarding_tokens_credential_fk_idx" ON "router_onboarding_tokens" ("credential_id") WHERE "credential_id" IS NOT NULL;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "router_identity_settings" (
  "tenant_id" uuid PRIMARY KEY NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
  "mode" text DEFAULT 'watch' NOT NULL,
  "changed_at" timestamp with time zone DEFAULT now() NOT NULL,
  "changed_by_id" uuid,
  "watch_until" timestamp with time zone,
  CONSTRAINT "router_identity_settings_mode_chk" CHECK ("mode" IN ('watch','enforce'))
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "router_identity_daily" (
  "nas_id" uuid NOT NULL REFERENCES "nas_devices"("id") ON DELETE CASCADE,
  "day" date NOT NULL,
  "tenant_id" uuid NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
  "matched" bigint DEFAULT 0 NOT NULL,
  "unknown_address" bigint DEFAULT 0 NOT NULL,
  "other_router" bigint DEFAULT 0 NOT NULL,
  "missing" bigint DEFAULT 0 NOT NULL,
  "refused" bigint DEFAULT 0 NOT NULL,
  "last_claimed" text,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  PRIMARY KEY ("nas_id", "day")
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "router_identity_daily_tenant_idx" ON "router_identity_daily" ("tenant_id", "day");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "router_hubs" (
  "name" text PRIMARY KEY NOT NULL,
  "reported_at" timestamp with time zone,
  "report" jsonb,
  "list_version" bigint,
  "list_applied_at" timestamp with time zone,
  "cleanup" boolean DEFAULT false NOT NULL,
  "unknown_keys" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "confirmed_keys" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "removed_keys" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
INSERT INTO "router_credentials" ("tenant_id", "nas_id", "status", "public_key", "tunnel_ip", "registered_at")
SELECT DISTINCT ON ("wg_public_key") "tenant_id", "id", 'active', "wg_public_key", "tunnel_ip", "created_at"
FROM "nas_devices"
WHERE "wg_public_key" IS NOT NULL
ORDER BY "wg_public_key", "last_heartbeat_at" DESC NULLS LAST, "created_at"
ON CONFLICT DO NOTHING;--> statement-breakpoint
DO $$
DECLARE t text; doubles int;
BEGIN
  FOREACH t IN ARRAY ARRAY['router_credentials','router_identity_settings','router_identity_daily'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (tenant_id >= app_rls_lo() AND tenant_id <= app_rls_hi()) WITH CHECK (tenant_id >= app_rls_lo() AND tenant_id <= app_rls_hi())', t);
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'netport_app') THEN
    EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON router_credentials, router_identity_settings, router_identity_daily, router_hubs TO netport_app';
  END IF;
  SELECT count(*) INTO doubles FROM nas_devices n
    WHERE n.wg_public_key IS NOT NULL AND NOT EXISTS (SELECT 1 FROM router_credentials c WHERE c.nas_id = n.id AND c.public_key = n.wg_public_key);
  IF doubles > 0 THEN
    RAISE WARNING 'router_identity: % router(s) share a tunnel key with another router. They were left as they are; see the router report.', doubles;
  END IF;
END $$;
