CREATE TABLE "router_heartbeats" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"nas_id" uuid NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"uptime_seconds" bigint,
	"cpu_load" real,
	"free_memory_bytes" bigint,
	"version" text,
	"active_pppoe" integer,
	"active_hotspot" integer,
	"wan" jsonb
);
--> statement-breakpoint
CREATE TABLE "router_onboarding_tokens" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"nas_id" uuid NOT NULL,
	"token_hash" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"fetched_at" timestamp with time zone,
	"used_at" timestamp with time zone,
	"created_by_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sites" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"name" text NOT NULL,
	"kind" text DEFAULT 'pop' NOT NULL,
	"county" text,
	"latitude" double precision,
	"longitude" double precision,
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "nas_devices" ADD COLUMN "site_id" uuid;--> statement-breakpoint
ALTER TABLE "nas_devices" ADD COLUMN "role" text DEFAULT 'both' NOT NULL;--> statement-breakpoint
ALTER TABLE "nas_devices" ADD COLUMN "mode" text DEFAULT 'api' NOT NULL;--> statement-breakpoint
ALTER TABLE "nas_devices" ADD COLUMN "onboarding" text DEFAULT 'manual' NOT NULL;--> statement-breakpoint
ALTER TABLE "nas_devices" ADD COLUMN "network_config" jsonb;--> statement-breakpoint
ALTER TABLE "nas_devices" ADD COLUMN "tunnel_ip" text;--> statement-breakpoint
ALTER TABLE "nas_devices" ADD COLUMN "wg_public_key" text;--> statement-breakpoint
ALTER TABLE "nas_devices" ADD COLUMN "radius_secret_enc" text;--> statement-breakpoint
ALTER TABLE "nas_devices" ADD COLUMN "agent_token_hash" text;--> statement-breakpoint
ALTER TABLE "nas_devices" ADD COLUMN "router_os_version" text;--> statement-breakpoint
ALTER TABLE "nas_devices" ADD COLUMN "board_name" text;--> statement-breakpoint
ALTER TABLE "nas_devices" ADD COLUMN "serial_number" text;--> statement-breakpoint
ALTER TABLE "nas_devices" ADD COLUMN "last_heartbeat_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "nas_devices" ADD COLUMN "collection_account_id" uuid;--> statement-breakpoint
ALTER TABLE "router_heartbeats" ADD CONSTRAINT "router_heartbeats_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "router_heartbeats" ADD CONSTRAINT "router_heartbeats_nas_id_nas_devices_id_fk" FOREIGN KEY ("nas_id") REFERENCES "public"."nas_devices"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "router_onboarding_tokens" ADD CONSTRAINT "router_onboarding_tokens_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "router_onboarding_tokens" ADD CONSTRAINT "router_onboarding_tokens_nas_id_nas_devices_id_fk" FOREIGN KEY ("nas_id") REFERENCES "public"."nas_devices"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sites" ADD CONSTRAINT "sites_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "router_heartbeats_nas_time_idx" ON "router_heartbeats" USING btree ("tenant_id","nas_id","received_at");--> statement-breakpoint
CREATE UNIQUE INDEX "router_onboarding_tokens_hash_uq" ON "router_onboarding_tokens" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX "router_onboarding_tokens_nas_idx" ON "router_onboarding_tokens" USING btree ("tenant_id","nas_id");--> statement-breakpoint
CREATE UNIQUE INDEX "sites_tenant_name_uq" ON "sites" USING btree ("tenant_id",lower("name"));--> statement-breakpoint
ALTER TABLE "nas_devices" ADD CONSTRAINT "nas_devices_site_id_sites_id_fk" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nas_devices" ADD CONSTRAINT "nas_devices_collection_account_id_tenant_collection_accounts_id_fk" FOREIGN KEY ("collection_account_id") REFERENCES "public"."tenant_collection_accounts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "nas_devices_site_idx" ON "nas_devices" USING btree ("tenant_id","site_id");--> statement-breakpoint
CREATE UNIQUE INDEX "nas_devices_tunnel_ip_uq" ON "nas_devices" USING btree ("tunnel_ip") WHERE "nas_devices"."tunnel_ip" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "nas_devices_agent_token_uq" ON "nas_devices" USING btree ("agent_token_hash") WHERE "nas_devices"."agent_token_hash" is not null;--> statement-breakpoint
-- Global (cross-tenant) allocator for router tunnel /32s: the hubs route by tunnel IP.
CREATE SEQUENCE IF NOT EXISTS "router_tunnel_seq" START WITH 1 MINVALUE 1;--> statement-breakpoint
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['sites', 'router_onboarding_tokens', 'router_heartbeats'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (app_rls_bypass() OR tenant_id = app_current_tenant()) WITH CHECK (app_rls_bypass() OR tenant_id = app_current_tenant())',
      t
    );
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'netport_app') THEN
    EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON sites, router_onboarding_tokens, router_heartbeats TO netport_app';
    EXECUTE 'GRANT USAGE, SELECT ON SEQUENCE router_tunnel_seq TO netport_app';
  END IF;
END $$;
