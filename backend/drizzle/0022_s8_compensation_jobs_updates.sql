CREATE TABLE "compensation_grants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"run_id" uuid NOT NULL,
	"incident_id" uuid,
	"customer_id" uuid NOT NULL,
	"subscription_id" uuid,
	"kind" text NOT NULL,
	"seconds" integer DEFAULT 0 NOT NULL,
	"amount" integer DEFAULT 0 NOT NULL,
	"value" integer DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"skip_reason" text,
	"extension_id" uuid,
	"credit_id" uuid,
	"applied_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "compensation_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"source" text NOT NULL,
	"incident_id" uuid,
	"title" text NOT NULL,
	"filters" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"grant" jsonb NOT NULL,
	"message" text,
	"notify_in_app" boolean DEFAULT true NOT NULL,
	"notify_sms" boolean DEFAULT false NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"customer_count" integer DEFAULT 0 NOT NULL,
	"total_value" integer DEFAULT 0 NOT NULL,
	"applied_count" integer DEFAULT 0 NOT NULL,
	"skipped_count" integer DEFAULT 0 NOT NULL,
	"note" text,
	"created_by_id" uuid,
	"requested_by_id" uuid,
	"requested_at" timestamp with time zone,
	"decided_by_id" uuid,
	"decided_at" timestamp with time zone,
	"decision_note" text,
	"applied_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "compensation_runs_total_nonneg" CHECK ("compensation_runs"."total_value" >= 0)
);
--> statement-breakpoint
CREATE TABLE "job_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"job_id" uuid NOT NULL,
	"type" text NOT NULL,
	"actor_type" text NOT NULL,
	"actor_id" uuid,
	"body" text,
	"data" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "jobs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"type" text NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"priority" text DEFAULT 'normal' NOT NULL,
	"title" text NOT NULL,
	"description" text,
	"customer_id" uuid,
	"site_id" uuid,
	"nas_id" uuid,
	"incident_id" uuid,
	"ticket_id" uuid,
	"assignee_id" uuid,
	"address" text,
	"scheduled_start" timestamp with time zone,
	"scheduled_end" timestamp with time zone,
	"due_at" timestamp with time zone,
	"checklist" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"materials" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"photos" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"check_in" jsonb,
	"en_route_at" timestamp with time zone,
	"arrived_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"cancelled_at" timestamp with time zone,
	"completion_notes" text,
	"confirm_code_hash" text,
	"confirm_code_expires_at" timestamp with time zone,
	"confirm_attempts" integer DEFAULT 0 NOT NULL,
	"customer_confirmed_at" timestamp with time zone,
	"confirmed_via" text,
	"created_by_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "router_update_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"run_id" uuid NOT NULL,
	"nas_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"from_version" text,
	"to_version" text,
	"firmware_from" text,
	"firmware_to" text,
	"step" text,
	"error" text,
	"started_at" timestamp with time zone,
	"deadline_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "router_update_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"channel" text NOT NULL,
	"target_version" text NOT NULL,
	"status" text DEFAULT 'scheduled' NOT NULL,
	"window_start" text,
	"window_end" text,
	"batch_size" integer DEFAULT 3 NOT NULL,
	"upgrade_firmware" boolean DEFAULT true NOT NULL,
	"halt_reason" text,
	"created_by_id" uuid,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "routeros_releases" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"channel" text NOT NULL,
	"version" text NOT NULL,
	"released_at" timestamp with time zone,
	"security" boolean DEFAULT false NOT NULL,
	"cves" text[] DEFAULT '{}'::text[] NOT NULL,
	"changelog" text,
	"latest" boolean DEFAULT false NOT NULL,
	"fetched_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "tenant_settings" ADD COLUMN "outage_credit_policy" jsonb DEFAULT '{"enabled":true,"minHours":4,"unit":"day","onlyOnline":true,"onlineWindowMinutes":60,"autoApply":false,"approvalAbove":5000,"notify":true}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "tenant_settings" ADD COLUMN "router_update_prefs" jsonb DEFAULT '{"channel":"stable","windowStart":"02:00","windowEnd":"04:00","batchSize":3}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "nas_devices" ADD COLUMN "facts" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "compensation_grants" ADD CONSTRAINT "compensation_grants_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "compensation_grants" ADD CONSTRAINT "compensation_grants_run_id_compensation_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."compensation_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "compensation_grants" ADD CONSTRAINT "compensation_grants_incident_id_incidents_id_fk" FOREIGN KEY ("incident_id") REFERENCES "public"."incidents"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "compensation_grants" ADD CONSTRAINT "compensation_grants_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "compensation_grants" ADD CONSTRAINT "compensation_grants_subscription_id_subscriptions_id_fk" FOREIGN KEY ("subscription_id") REFERENCES "public"."subscriptions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "compensation_runs" ADD CONSTRAINT "compensation_runs_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "compensation_runs" ADD CONSTRAINT "compensation_runs_incident_id_incidents_id_fk" FOREIGN KEY ("incident_id") REFERENCES "public"."incidents"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "compensation_runs" ADD CONSTRAINT "compensation_runs_created_by_id_staff_users_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."staff_users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "compensation_runs" ADD CONSTRAINT "compensation_runs_requested_by_id_staff_users_id_fk" FOREIGN KEY ("requested_by_id") REFERENCES "public"."staff_users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "compensation_runs" ADD CONSTRAINT "compensation_runs_decided_by_id_staff_users_id_fk" FOREIGN KEY ("decided_by_id") REFERENCES "public"."staff_users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_events" ADD CONSTRAINT "job_events_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_events" ADD CONSTRAINT "job_events_job_id_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_site_id_sites_id_fk" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_nas_id_nas_devices_id_fk" FOREIGN KEY ("nas_id") REFERENCES "public"."nas_devices"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_incident_id_incidents_id_fk" FOREIGN KEY ("incident_id") REFERENCES "public"."incidents"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_assignee_id_staff_users_id_fk" FOREIGN KEY ("assignee_id") REFERENCES "public"."staff_users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_created_by_id_staff_users_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."staff_users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "router_update_items" ADD CONSTRAINT "router_update_items_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "router_update_items" ADD CONSTRAINT "router_update_items_run_id_router_update_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."router_update_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "router_update_items" ADD CONSTRAINT "router_update_items_nas_id_nas_devices_id_fk" FOREIGN KEY ("nas_id") REFERENCES "public"."nas_devices"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "router_update_runs" ADD CONSTRAINT "router_update_runs_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "router_update_runs" ADD CONSTRAINT "router_update_runs_created_by_id_staff_users_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."staff_users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "compensation_grants_run_customer_uq" ON "compensation_grants" USING btree ("run_id","customer_id");--> statement-breakpoint
CREATE UNIQUE INDEX "compensation_grants_incident_customer_uq" ON "compensation_grants" USING btree ("incident_id","customer_id") WHERE incident_id is not null and status <> 'skipped';--> statement-breakpoint
CREATE INDEX "compensation_grants_customer_idx" ON "compensation_grants" USING btree ("tenant_id","customer_id","created_at");--> statement-breakpoint
CREATE INDEX "compensation_grants_pending_idx" ON "compensation_grants" USING btree ("run_id") WHERE status = 'pending';--> statement-breakpoint
CREATE UNIQUE INDEX "compensation_runs_number_uq" ON "compensation_runs" USING btree ("tenant_id","number");--> statement-breakpoint
CREATE INDEX "compensation_runs_status_idx" ON "compensation_runs" USING btree ("tenant_id","status","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "compensation_runs_incident_auto_uq" ON "compensation_runs" USING btree ("incident_id") WHERE source = 'incident';--> statement-breakpoint
CREATE INDEX "job_events_job_idx" ON "job_events" USING btree ("job_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "jobs_number_uq" ON "jobs" USING btree ("tenant_id","number");--> statement-breakpoint
CREATE INDEX "jobs_status_idx" ON "jobs" USING btree ("tenant_id","status","scheduled_start");--> statement-breakpoint
CREATE INDEX "jobs_assignee_idx" ON "jobs" USING btree ("tenant_id","assignee_id","status");--> statement-breakpoint
CREATE INDEX "jobs_customer_idx" ON "jobs" USING btree ("tenant_id","customer_id") WHERE customer_id is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "jobs_incident_task_uq" ON "jobs" USING btree ("incident_id") WHERE type = 'incident' and status <> 'cancelled';--> statement-breakpoint
CREATE UNIQUE INDEX "router_update_items_run_nas_uq" ON "router_update_items" USING btree ("run_id","nas_id");--> statement-breakpoint
CREATE INDEX "router_update_items_run_idx" ON "router_update_items" USING btree ("run_id","position");--> statement-breakpoint
CREATE UNIQUE INDEX "router_update_items_active_nas_uq" ON "router_update_items" USING btree ("nas_id") WHERE status in ('pending','installing','rebooting','firmware');--> statement-breakpoint
CREATE UNIQUE INDEX "router_update_runs_number_uq" ON "router_update_runs" USING btree ("tenant_id","number");--> statement-breakpoint
CREATE INDEX "router_update_runs_status_idx" ON "router_update_runs" USING btree ("tenant_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "routeros_releases_channel_version_uq" ON "routeros_releases" USING btree ("channel","version");--> statement-breakpoint
-- Tenant isolation for the new tables.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['compensation_runs','compensation_grants','jobs','job_events','router_update_runs','router_update_items'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (app_rls_bypass() OR tenant_id = app_current_tenant()) WITH CHECK (app_rls_bypass() OR tenant_id = app_current_tenant())', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'netport_app') THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO netport_app', t);
    END IF;
  END LOOP;
  -- MikroTik's public release list: shared by every tenant, written only by the platform poller.
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'netport_app') THEN
    GRANT SELECT, INSERT, UPDATE ON routeros_releases TO netport_app;
  END IF;
END $$;
--> statement-breakpoint
INSERT INTO permissions (code, module, label, description) VALUES
  ('compensation.manage','customers','Plan compensation','Choose who gets extra time or credit after an outage or as goodwill, preview the cost and ask for approval.'),
  ('compensation.approve','finance','Approve compensation','Approve or reject compensation someone else planned. Nobody approves their own.'),
  ('compliance.export','finance','Compliance report','Download the monthly outage, complaint and compensation report for the regulator.'),
  ('jobs.view','support','See field jobs','See installs, repairs and outage tasks, who has them and when.'),
  ('jobs.manage','support','Plan field jobs','Create, assign, schedule and cancel field jobs.'),
  ('jobs.work','support','Do field jobs','Work on jobs assigned to you: on the way, arrived, checklist, photos, customer sign-off.'),
  ('network.updates','network','Update routers','Schedule RouterOS updates (canary first, in the maintenance window) and stop them.')
ON CONFLICT (code) DO UPDATE SET module = EXCLUDED.module, label = EXCLUDED.label, description = EXCLUDED.description;
--> statement-breakpoint
INSERT INTO staff_role_permissions (tenant_id, role_id, permission_code)
SELECT r.tenant_id, r.id, p.code
FROM staff_roles r
JOIN (VALUES
  ('super_admin','compensation.manage'), ('super_admin','compensation.approve'), ('super_admin','compliance.export'),
  ('super_admin','jobs.view'), ('super_admin','jobs.manage'), ('super_admin','jobs.work'), ('super_admin','network.updates'),
  ('customer_service','compensation.manage'), ('customer_service','jobs.view'),
  ('accounting','compensation.approve'), ('accounting','compliance.export'),
  ('tech_support','jobs.view'), ('tech_support','jobs.work'), ('tech_support','network.updates')
) AS p(slug, code) ON p.slug = r.slug
WHERE r.is_preset
ON CONFLICT DO NOTHING;
