CREATE TABLE "platform_sequences" (
	"key" text PRIMARY KEY NOT NULL,
	"value" integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE "platform_status_posts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"title" text NOT NULL,
	"body" text NOT NULL,
	"severity" text NOT NULL,
	"components" text[] DEFAULT '{}'::text[] NOT NULL,
	"starts_at" timestamp with time zone DEFAULT now() NOT NULL,
	"resolved_at" timestamp with time zone,
	"resolution" text,
	"created_by_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "support_access_grants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"kind" text DEFAULT 'granted' NOT NULL,
	"status" text NOT NULL,
	"level" text DEFAULT 'view' NOT NULL,
	"reason" text NOT NULL,
	"requested_by_id" uuid,
	"decided_by_staff_id" uuid,
	"decided_by_name" text,
	"starts_at" timestamp with time zone,
	"expires_at" timestamp with time zone,
	"ended_at" timestamp with time zone,
	"ended_by" text,
	"first_used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "tenant_health" (
	"tenant_id" uuid PRIMARY KEY NOT NULL,
	"level" text NOT NULL,
	"score" integer NOT NULL,
	"reasons" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"signals" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"level_since" timestamp with time zone DEFAULT now() NOT NULL,
	"alerted_at" timestamp with time zone,
	"computed_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "tenant_usage_daily" (
	"tenant_id" uuid NOT NULL,
	"day" date NOT NULL,
	"active_subscribers" integer DEFAULT 0 NOT NULL,
	"active_pppoe" integer DEFAULT 0 NOT NULL,
	"customers" integer DEFAULT 0 NOT NULL,
	"collections_kes" integer DEFAULT 0 NOT NULL,
	"hotspot_revenue_kes" integer DEFAULT 0 NOT NULL,
	"sms_segments" integer DEFAULT 0 NOT NULL,
	"whatsapp_messages" integer DEFAULT 0 NOT NULL,
	"ai_credits" integer DEFAULT 0 NOT NULL,
	"routers" integer DEFAULT 0 NOT NULL,
	"routers_online" integer DEFAULT 0 NOT NULL,
	"staff" integer DEFAULT 0 NOT NULL,
	"sites" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tenant_usage_daily_tenant_id_day_pk" PRIMARY KEY("tenant_id","day")
);
--> statement-breakpoint
CREATE TABLE "whats_new_seen" (
	"principal_type" text NOT NULL,
	"principal_id" uuid NOT NULL,
	"seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "whats_new_seen_principal_type_principal_id_pk" PRIMARY KEY("principal_type","principal_id")
);
--> statement-breakpoint
ALTER TABLE "platform_plans" ADD COLUMN "router_limit" integer;--> statement-breakpoint
ALTER TABLE "platform_plans" ADD COLUMN "staff_limit" integer;--> statement-breakpoint
ALTER TABLE "platform_plans" ADD COLUMN "site_limit" integer;--> statement-breakpoint
ALTER TABLE "platform_plans" ADD COLUMN "feature_keys" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "platform_receiving_settings" ADD COLUMN "invoice_review" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN "entitlement_overrides" jsonb;--> statement-breakpoint
ALTER TABLE "tenant_settings" ADD COLUMN "status_page" jsonb DEFAULT '{"enabled":false,"historyDays":30}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "tenant_settings" ADD COLUMN "whats_new_digest" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "tenant_settings" ADD COLUMN "whats_new_digest_sent" text;--> statement-breakpoint
ALTER TABLE "sessions" ADD COLUMN "support_grant_id" uuid;--> statement-breakpoint
ALTER TABLE "support_access_grants" ADD CONSTRAINT "support_access_grants_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_access_grants" ADD CONSTRAINT "support_access_grants_requested_by_id_platform_users_id_fk" FOREIGN KEY ("requested_by_id") REFERENCES "public"."platform_users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tenant_health" ADD CONSTRAINT "tenant_health_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tenant_usage_daily" ADD CONSTRAINT "tenant_usage_daily_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "platform_status_posts_time_idx" ON "platform_status_posts" USING btree ("starts_at");--> statement-breakpoint
CREATE INDEX "support_access_tenant_idx" ON "support_access_grants" USING btree ("tenant_id","created_at");--> statement-breakpoint
CREATE INDEX "support_access_open_idx" ON "support_access_grants" USING btree ("status","expires_at");--> statement-breakpoint
CREATE INDEX "tenant_usage_daily_day_idx" ON "tenant_usage_daily" USING btree ("day");--> statement-breakpoint
-- What each plan includes (editable in Platform -> Plans). Follows the public pricing page.
UPDATE platform_plans SET router_limit = 1, staff_limit = 3, site_limit = 1, feature_keys = ARRAY['hotspot'] WHERE id = 'starter';--> statement-breakpoint
UPDATE platform_plans SET router_limit = 5, staff_limit = 10, feature_keys = ARRAY['hotspot','resellers','outage_credits'] WHERE id = 'growth';--> statement-breakpoint
UPDATE platform_plans SET feature_keys = ARRAY['hotspot','resellers','outage_credits','whatsapp','ai_agent','android_app','custom_domain','white_label'] WHERE id IN ('scale','enterprise');--> statement-breakpoint
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['tenant_usage_daily','tenant_health','support_access_grants'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (app_rls_bypass() OR tenant_id = app_current_tenant()) WITH CHECK (app_rls_bypass() OR tenant_id = app_current_tenant())', t);
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'netport_app') THEN
    FOREACH t IN ARRAY ARRAY['tenant_usage_daily','tenant_health','support_access_grants','platform_sequences','platform_status_posts','whats_new_seen'] LOOP
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO netport_app', t);
    END LOOP;
  END IF;
END $$;
