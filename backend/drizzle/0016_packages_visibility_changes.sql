CREATE TABLE "tenant_counters" (
	"tenant_id" uuid NOT NULL,
	"key" text NOT NULL,
	"value" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "tenant_counters_tenant_id_key_pk" PRIMARY KEY("tenant_id","key")
);
--> statement-breakpoint
CREATE TABLE "customer_plan_overrides" (
	"tenant_id" uuid NOT NULL,
	"customer_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "customer_plan_overrides_customer_id_plan_id_pk" PRIMARY KEY("customer_id","plan_id"),
	CONSTRAINT "customer_plan_overrides_kind_ck" CHECK ("customer_plan_overrides"."kind" in ('hide','only'))
);
--> statement-breakpoint
CREATE TABLE "plan_allowlist" (
	"tenant_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"customer_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "plan_allowlist_plan_id_customer_id_pk" PRIMARY KEY("plan_id","customer_id")
);
--> statement-breakpoint
CREATE TABLE "subscription_changes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"subscription_id" uuid NOT NULL,
	"customer_id" uuid NOT NULL,
	"from_plan_id" uuid,
	"to_plan_id" uuid NOT NULL,
	"mode" text NOT NULL,
	"status" text NOT NULL,
	"effective_at" timestamp with time zone NOT NULL,
	"invoice_id" uuid,
	"amount" integer DEFAULT 0 NOT NULL,
	"credit" integer DEFAULT 0 NOT NULL,
	"applied_at" timestamp with time zone,
	"cancelled_at" timestamp with time zone,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "subscriptions" DROP CONSTRAINT "subscriptions_scheduled_plan_id_plans_id_fk";
--> statement-breakpoint
DROP INDEX "subscriptions_scheduled_idx";--> statement-breakpoint
DROP INDEX "service_accounts_nas_user_uq";--> statement-breakpoint
DROP INDEX "service_accounts_tenant_user_idx";--> statement-breakpoint
ALTER TABLE "tenant_settings" ADD COLUMN "plan_change_policy" jsonb DEFAULT '{"upgrade":"prorate_now","downgrade":"next_renewal"}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "tenant_settings" ADD COLUMN "username_policies" jsonb DEFAULT '{"pppoe":{"pattern":"{account}","prefix":"","passwordMode":"alnum","passwordLength":8},"hotspot":{"pattern":"{phone}","prefix":"","passwordMode":"numeric","passwordLength":6}}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN "tags" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN "period_unit" text;--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN "period_value" integer;--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN "proration_credit" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "plans" ADD COLUMN "kind" text DEFAULT 'pppoe' NOT NULL;--> statement-breakpoint
ALTER TABLE "plans" ADD COLUMN "upload_mbps" integer;--> statement-breakpoint
ALTER TABLE "plans" ADD COLUMN "burst" jsonb;--> statement-breakpoint
ALTER TABLE "plans" ADD COLUMN "validity_unit" text DEFAULT 'days' NOT NULL;--> statement-breakpoint
ALTER TABLE "plans" ADD COLUMN "validity_value" integer DEFAULT 30 NOT NULL;--> statement-breakpoint
ALTER TABLE "plans" ADD COLUMN "validity_mode" text DEFAULT 'continuous' NOT NULL;--> statement-breakpoint
ALTER TABLE "plans" ADD COLUMN "data_cap_mb" integer;--> statement-breakpoint
ALTER TABLE "plans" ADD COLUMN "fup_mbps" integer;--> statement-breakpoint
ALTER TABLE "plans" ADD COLUMN "time_window" jsonb;--> statement-breakpoint
ALTER TABLE "plans" ADD COLUMN "anti_tethering" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "plans" ADD COLUMN "visible_on" text[] DEFAULT '{portal,app,reseller}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "plans" ADD COLUMN "site_ids" uuid[];--> statement-breakpoint
ALTER TABLE "plans" ADD COLUMN "visibility" text DEFAULT 'public' NOT NULL;--> statement-breakpoint
ALTER TABLE "plans" ADD COLUMN "visibility_rules" jsonb;--> statement-breakpoint
ALTER TABLE "plans" ADD COLUMN "badge" text;--> statement-breakpoint
-- Packages keep their historical period: billing_cycle_days becomes validity in days.
UPDATE "plans" SET "validity_unit" = 'days', "validity_value" = "billing_cycle_days";--> statement-breakpoint
ALTER TABLE "tenant_counters" ADD CONSTRAINT "tenant_counters_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_plan_overrides" ADD CONSTRAINT "customer_plan_overrides_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_plan_overrides" ADD CONSTRAINT "customer_plan_overrides_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_plan_overrides" ADD CONSTRAINT "customer_plan_overrides_plan_id_plans_id_fk" FOREIGN KEY ("plan_id") REFERENCES "public"."plans"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plan_allowlist" ADD CONSTRAINT "plan_allowlist_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plan_allowlist" ADD CONSTRAINT "plan_allowlist_plan_id_plans_id_fk" FOREIGN KEY ("plan_id") REFERENCES "public"."plans"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plan_allowlist" ADD CONSTRAINT "plan_allowlist_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscription_changes" ADD CONSTRAINT "subscription_changes_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscription_changes" ADD CONSTRAINT "subscription_changes_subscription_id_subscriptions_id_fk" FOREIGN KEY ("subscription_id") REFERENCES "public"."subscriptions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscription_changes" ADD CONSTRAINT "subscription_changes_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscription_changes" ADD CONSTRAINT "subscription_changes_from_plan_id_plans_id_fk" FOREIGN KEY ("from_plan_id") REFERENCES "public"."plans"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscription_changes" ADD CONSTRAINT "subscription_changes_to_plan_id_plans_id_fk" FOREIGN KEY ("to_plan_id") REFERENCES "public"."plans"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscription_changes" ADD CONSTRAINT "subscription_changes_invoice_id_invoices_id_fk" FOREIGN KEY ("invoice_id") REFERENCES "public"."invoices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "plan_allowlist_customer_idx" ON "plan_allowlist" USING btree ("tenant_id","customer_id");--> statement-breakpoint
CREATE UNIQUE INDEX "subscription_changes_one_booked_uq" ON "subscription_changes" USING btree ("subscription_id") WHERE status = 'scheduled';--> statement-breakpoint
CREATE INDEX "subscription_changes_due_idx" ON "subscription_changes" USING btree ("effective_at") WHERE status = 'scheduled';--> statement-breakpoint
CREATE INDEX "subscription_changes_customer_idx" ON "subscription_changes" USING btree ("tenant_id","customer_id","created_at");--> statement-breakpoint
CREATE INDEX "customers_tags_gin" ON "customers" USING gin ("tags");--> statement-breakpoint
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM service_accounts GROUP BY tenant_id, username HAVING count(*) > 1) THEN
    RAISE EXCEPTION 'Duplicate service-account usernames within a tenant: rename them before migrating (RADIUS needs unique usernames).';
  END IF;
END $$;--> statement-breakpoint
CREATE UNIQUE INDEX "service_accounts_tenant_user_uq" ON "service_accounts" USING btree ("tenant_id","username");--> statement-breakpoint
-- Booked changes move to subscription_changes before their columns go.
INSERT INTO "subscription_changes" ("tenant_id", "subscription_id", "customer_id", "from_plan_id", "to_plan_id", "mode", "status", "effective_at", "invoice_id", "amount")
SELECT s.tenant_id, s.id, s.customer_id, s.plan_id, s.scheduled_plan_id, 'scheduled', 'scheduled', s.scheduled_plan_at, s.scheduled_invoice_id, coalesce(i.amount, 0)
FROM "subscriptions" s LEFT JOIN "invoices" i ON i.id = s.scheduled_invoice_id
WHERE s.scheduled_plan_id IS NOT NULL AND s.scheduled_plan_at IS NOT NULL;--> statement-breakpoint
ALTER TABLE "subscriptions" DROP COLUMN "scheduled_plan_id";--> statement-breakpoint
ALTER TABLE "subscriptions" DROP COLUMN "scheduled_plan_at";--> statement-breakpoint
ALTER TABLE "subscriptions" DROP COLUMN "scheduled_invoice_id";--> statement-breakpoint
ALTER TABLE "plans" ADD CONSTRAINT "plans_validity_ck" CHECK ("plans"."validity_value" > 0 and "plans"."validity_unit" in ('minutes','hours','days','months'));--> statement-breakpoint
ALTER TABLE "plans" ADD CONSTRAINT "plans_rates_ck" CHECK ("plans"."speed_mbps" > 0 and coalesce("plans"."upload_mbps", 1) > 0 and coalesce("plans"."fup_mbps", 1) > 0 and coalesce("plans"."data_cap_mb", 1) > 0);--> statement-breakpoint
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['tenant_counters', 'customer_plan_overrides', 'plan_allowlist', 'subscription_changes'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (app_rls_bypass() OR tenant_id = app_current_tenant()) WITH CHECK (app_rls_bypass() OR tenant_id = app_current_tenant())', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'netport_app') THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO netport_app', t);
    END IF;
  END LOOP;
END $$;
