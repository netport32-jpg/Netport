CREATE TABLE "marketing_consent_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"customer_id" uuid NOT NULL,
	"granted" boolean NOT NULL,
	"source" text NOT NULL,
	"actor_type" text NOT NULL,
	"actor_id" uuid,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sms_inbound_messages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"gateway_id" uuid,
	"from_phone" text NOT NULL,
	"customer_id" uuid,
	"keyword" text,
	"text" text NOT NULL,
	"action" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "tenant_sms_gateways" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"name" text NOT NULL,
	"provider" text NOT NULL,
	"spec" jsonb,
	"config" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"secrets_enc" text,
	"secret_keys" text[] DEFAULT '{}'::text[] NOT NULL,
	"sender_id" text,
	"sender_id_status" text DEFAULT 'unknown' NOT NULL,
	"classes" text[] DEFAULT '{otp,transactional,marketing}'::text[] NOT NULL,
	"priority" integer DEFAULT 100 NOT NULL,
	"is_active" boolean DEFAULT false NOT NULL,
	"verified_at" timestamp with time zone,
	"webhook_token_hash" text NOT NULL,
	"webhook_token_enc" text NOT NULL,
	"last_health" jsonb,
	"created_by_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "incident_affected" (
	"incident_id" uuid NOT NULL,
	"customer_id" uuid NOT NULL,
	"tenant_id" uuid NOT NULL,
	"service_account_id" uuid,
	"nas_id" uuid,
	"added_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "incident_affected_incident_id_customer_id_pk" PRIMARY KEY("incident_id","customer_id")
);
--> statement-breakpoint
CREATE TABLE "incident_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"incident_id" uuid NOT NULL,
	"type" text NOT NULL,
	"actor_type" text NOT NULL,
	"actor_id" uuid,
	"body" text,
	"data" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "incidents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"scope" text NOT NULL,
	"signal" text NOT NULL,
	"correlation_key" text,
	"site_id" uuid,
	"nas_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"title" text NOT NULL,
	"status" text DEFAULT 'suspected' NOT NULL,
	"severity" text DEFAULT 'minor' NOT NULL,
	"customer_impact" boolean DEFAULT true NOT NULL,
	"affected_count" integer DEFAULT 0 NOT NULL,
	"public_message" text,
	"eta" timestamp with time zone,
	"root_cause" text,
	"force_majeure" boolean DEFAULT false NOT NULL,
	"pause_suspensions" boolean DEFAULT true NOT NULL,
	"metrics" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"confirmed_at" timestamp with time zone,
	"resolved_at" timestamp with time zone,
	"last_signal_at" timestamp with time zone,
	"clear_since" timestamp with time zone,
	"paged_at" timestamp with time zone,
	"notified_at" timestamp with time zone,
	"resolved_notified_at" timestamp with time zone,
	"resolved_by" text,
	"created_by_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DROP INDEX "message_delivery_logs_provider_uq";--> statement-breakpoint
ALTER TABLE "tenant_settings" ADD COLUMN "sms_platform_fallback" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "tenant_settings" ADD COLUMN "incident_prefs" jsonb DEFAULT '{"autoDetect":true,"pageOnCall":true,"notifyInApp":true,"notifySms":false,"attachTickets":true,"pauseSuspensions":true,"defaultOnCallStaffId":null}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN "marketing_consent" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN "marketing_consent_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN "marketing_consent_source" text;--> statement-breakpoint
ALTER TABLE "tickets" ADD COLUMN "incident_id" uuid;--> statement-breakpoint
ALTER TABLE "sites" ADD COLUMN "on_call_staff_id" uuid;--> statement-breakpoint
ALTER TABLE "message_delivery_logs" ADD COLUMN "gateway_id" uuid;--> statement-breakpoint
ALTER TABLE "message_delivery_logs" ADD COLUMN "message_key" text;--> statement-breakpoint
ALTER TABLE "message_delivery_logs" ADD COLUMN "attempt" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "message_delivery_logs" ADD COLUMN "dlr_status" text;--> statement-breakpoint
ALTER TABLE "message_delivery_logs" ADD COLUMN "dlr_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "marketing_consent_events" ADD CONSTRAINT "marketing_consent_events_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "marketing_consent_events" ADD CONSTRAINT "marketing_consent_events_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sms_inbound_messages" ADD CONSTRAINT "sms_inbound_messages_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sms_inbound_messages" ADD CONSTRAINT "sms_inbound_messages_gateway_id_tenant_sms_gateways_id_fk" FOREIGN KEY ("gateway_id") REFERENCES "public"."tenant_sms_gateways"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sms_inbound_messages" ADD CONSTRAINT "sms_inbound_messages_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tenant_sms_gateways" ADD CONSTRAINT "tenant_sms_gateways_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incident_affected" ADD CONSTRAINT "incident_affected_incident_id_incidents_id_fk" FOREIGN KEY ("incident_id") REFERENCES "public"."incidents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incident_affected" ADD CONSTRAINT "incident_affected_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incident_affected" ADD CONSTRAINT "incident_affected_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incident_affected" ADD CONSTRAINT "incident_affected_service_account_id_service_accounts_id_fk" FOREIGN KEY ("service_account_id") REFERENCES "public"."service_accounts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incident_affected" ADD CONSTRAINT "incident_affected_nas_id_nas_devices_id_fk" FOREIGN KEY ("nas_id") REFERENCES "public"."nas_devices"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incident_events" ADD CONSTRAINT "incident_events_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incident_events" ADD CONSTRAINT "incident_events_incident_id_incidents_id_fk" FOREIGN KEY ("incident_id") REFERENCES "public"."incidents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incidents" ADD CONSTRAINT "incidents_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incidents" ADD CONSTRAINT "incidents_site_id_sites_id_fk" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "marketing_consent_events_customer_idx" ON "marketing_consent_events" USING btree ("tenant_id","customer_id","created_at");--> statement-breakpoint
CREATE INDEX "sms_inbound_tenant_idx" ON "sms_inbound_messages" USING btree ("tenant_id","created_at");--> statement-breakpoint
CREATE INDEX "tenant_sms_gateways_tenant_idx" ON "tenant_sms_gateways" USING btree ("tenant_id","priority");--> statement-breakpoint
CREATE UNIQUE INDEX "tenant_sms_gateways_name_uq" ON "tenant_sms_gateways" USING btree ("tenant_id",lower("name"));--> statement-breakpoint
CREATE UNIQUE INDEX "tenant_sms_gateways_webhook_uq" ON "tenant_sms_gateways" USING btree ("webhook_token_hash");--> statement-breakpoint
CREATE INDEX "incident_affected_customer_idx" ON "incident_affected" USING btree ("tenant_id","customer_id");--> statement-breakpoint
CREATE INDEX "incident_events_incident_idx" ON "incident_events" USING btree ("incident_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "incidents_tenant_number_uq" ON "incidents" USING btree ("tenant_id","number");--> statement-breakpoint
CREATE INDEX "incidents_tenant_status_idx" ON "incidents" USING btree ("tenant_id","status","started_at");--> statement-breakpoint
CREATE UNIQUE INDEX "incidents_open_key_uq" ON "incidents" USING btree ("tenant_id","signal","correlation_key") WHERE status <> 'resolved' and correlation_key is not null;--> statement-breakpoint
CREATE INDEX "incidents_nas_gin" ON "incidents" USING gin ("nas_ids");--> statement-breakpoint
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_incident_id_incidents_id_fk" FOREIGN KEY ("incident_id") REFERENCES "public"."incidents"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sites" ADD CONSTRAINT "sites_on_call_staff_id_staff_users_id_fk" FOREIGN KEY ("on_call_staff_id") REFERENCES "public"."staff_users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "message_delivery_logs" ADD CONSTRAINT "message_delivery_logs_gateway_id_tenant_sms_gateways_id_fk" FOREIGN KEY ("gateway_id") REFERENCES "public"."tenant_sms_gateways"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "tickets_incident_idx" ON "tickets" USING btree ("tenant_id","incident_id") WHERE incident_id is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "message_delivery_logs_gateway_msg_uq" ON "message_delivery_logs" USING btree ("gateway_id","provider_message_id") WHERE provider_message_id is not null and gateway_id is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "message_delivery_logs_sent_key_uq" ON "message_delivery_logs" USING btree ("tenant_id","message_key") WHERE message_key is not null and status = 'sent';--> statement-breakpoint
CREATE UNIQUE INDEX "message_delivery_logs_provider_uq" ON "message_delivery_logs" USING btree ("provider","provider_message_id") WHERE provider_message_id is not null and gateway_id is null;--> statement-breakpoint
-- Tenant isolation for the new tables.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['tenant_sms_gateways','sms_inbound_messages','marketing_consent_events','incidents','incident_affected','incident_events'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (app_rls_bypass() OR tenant_id = app_current_tenant()) WITH CHECK (app_rls_bypass() OR tenant_id = app_current_tenant())', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'netport_app') THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO netport_app', t);
    END IF;
  END LOOP;
END $$;
--> statement-breakpoint
INSERT INTO permissions (code, module, label, description) VALUES
  ('network.incidents','network','Handle incidents','Declare, confirm and resolve outages, set the ETA and the message customers see, notify affected customers and page technicians.')
ON CONFLICT (code) DO UPDATE SET module = EXCLUDED.module, label = EXCLUDED.label, description = EXCLUDED.description;
--> statement-breakpoint
INSERT INTO staff_role_permissions (tenant_id, role_id, permission_code)
SELECT r.tenant_id, r.id, p.code
FROM staff_roles r
JOIN (VALUES ('super_admin','network.incidents'), ('tech_support','network.incidents')) AS p(slug, code)
  ON p.slug = r.slug
WHERE r.is_preset
ON CONFLICT DO NOTHING;
