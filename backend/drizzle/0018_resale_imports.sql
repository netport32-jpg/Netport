CREATE TABLE "access_voucher_attempts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"nas_id" uuid,
	"mac" text,
	"ip" text,
	"ok" boolean NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "access_voucher_batches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"name" text NOT NULL,
	"notes" text,
	"plan_id" uuid NOT NULL,
	"quantity" integer NOT NULL,
	"code_style" jsonb NOT NULL,
	"mode" text DEFAULT 'single' NOT NULL,
	"validity" text DEFAULT 'first_use' NOT NULL,
	"window_start" timestamp with time zone,
	"window_end" timestamp with time zone,
	"use_by" date,
	"device_limit" integer,
	"nas_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"site_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"face_value" integer,
	"reseller_id" uuid,
	"wholesale_price" integer,
	"status" text DEFAULT 'active' NOT NULL,
	"printed_at" timestamp with time zone,
	"client_key" text,
	"created_by_type" text NOT NULL,
	"created_by_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "voucher_batches_qty_ck" CHECK ("access_voucher_batches"."quantity" between 1 and 10000),
	CONSTRAINT "voucher_batches_window_ck" CHECK ("access_voucher_batches"."validity" <> 'fixed_window' or ("access_voucher_batches"."window_start" is not null and "access_voucher_batches"."window_end" > "access_voucher_batches"."window_start")),
	CONSTRAINT "voucher_batches_useby_ck" CHECK ("access_voucher_batches"."validity" <> 'use_by' or "access_voucher_batches"."use_by" is not null)
);
--> statement-breakpoint
CREATE TABLE "access_vouchers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"batch_id" uuid NOT NULL,
	"serial" integer NOT NULL,
	"code_hash" text NOT NULL,
	"code_enc" text NOT NULL,
	"code_last3" text NOT NULL,
	"pin_enc" text,
	"status" text DEFAULT 'unused' NOT NULL,
	"reseller_id" uuid,
	"sold_to_phone" text,
	"sold_at" timestamp with time zone,
	"sold_by_type" text,
	"sold_by_id" uuid,
	"sale_key" text,
	"first_used_at" timestamp with time zone,
	"expires_at" timestamp with time zone,
	"redeemed_nas_id" uuid,
	"bound_macs" text[] DEFAULT '{}'::text[] NOT NULL,
	"voided_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "reseller_prices" (
	"tenant_id" uuid NOT NULL,
	"reseller_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"price" integer NOT NULL,
	CONSTRAINT "reseller_prices_reseller_id_plan_id_pk" PRIMARY KEY("reseller_id","plan_id"),
	CONSTRAINT "reseller_prices_ck" CHECK ("reseller_prices"."price" >= 0)
);
--> statement-breakpoint
CREATE TABLE "reseller_wallet_ledger" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"reseller_id" uuid NOT NULL,
	"amount" integer NOT NULL,
	"kind" text NOT NULL,
	"payment_id" uuid,
	"batch_id" uuid,
	"note" text,
	"idempotency_key" text,
	"created_by_type" text NOT NULL,
	"created_by_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "reseller_ledger_nonzero_ck" CHECK ("reseller_wallet_ledger"."amount" <> 0)
);
--> statement-breakpoint
CREATE TABLE "resellers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"name" text NOT NULL,
	"phone" text NOT NULL,
	"email" text,
	"account_ref" text NOT NULL,
	"model" text DEFAULT 'wholesale' NOT NULL,
	"discount_pct" integer DEFAULT 0 NOT NULL,
	"credit_limit" integer DEFAULT 0 NOT NULL,
	"site_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"password_hash" text,
	"password_must_change" boolean DEFAULT true NOT NULL,
	"failed_login_count" integer DEFAULT 0 NOT NULL,
	"locked_until" timestamp with time zone,
	"last_login_at" timestamp with time zone,
	"parent_reseller_id" uuid,
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "resellers_discount_ck" CHECK ("resellers"."discount_pct" between 0 and 90),
	CONSTRAINT "resellers_credit_ck" CHECK ("resellers"."credit_limit" >= 0)
);
--> statement-breakpoint
CREATE TABLE "custom_field_definitions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"entity" text NOT NULL,
	"key" text NOT NULL,
	"label" text NOT NULL,
	"type" text NOT NULL,
	"options" text[] DEFAULT '{}'::text[] NOT NULL,
	"required" boolean DEFAULT false NOT NULL,
	"show_in_list" boolean DEFAULT false NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "import_mappings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"name" text NOT NULL,
	"target" text NOT NULL,
	"mapping" jsonb NOT NULL,
	"created_by_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "import_run_items" (
	"tenant_id" uuid NOT NULL,
	"run_id" uuid NOT NULL,
	"entity" text NOT NULL,
	"entity_id" uuid NOT NULL,
	CONSTRAINT "import_run_items_run_id_entity_entity_id_pk" PRIMARY KEY("run_id","entity","entity_id")
);
--> statement-breakpoint
CREATE TABLE "import_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"target" text NOT NULL,
	"file_name" text,
	"source_system" text,
	"mapping" jsonb NOT NULL,
	"status" text NOT NULL,
	"total_rows" integer DEFAULT 0 NOT NULL,
	"created_count" integer DEFAULT 0 NOT NULL,
	"updated_count" integer DEFAULT 0 NOT NULL,
	"skipped_count" integer DEFAULT 0 NOT NULL,
	"error_count" integer DEFAULT 0 NOT NULL,
	"errors" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_by_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	"undone_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "legacy_payments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"customer_id" uuid NOT NULL,
	"amount" integer NOT NULL,
	"paid_at" timestamp with time zone NOT NULL,
	"method" text,
	"reference" text,
	"note" text,
	"external_ref" text,
	"source_system" text,
	"import_run_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN "custom_fields" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN "external_ref" text;--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN "source_system" text;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "reseller_id" uuid;--> statement-breakpoint
ALTER TABLE "radius_sessions" ADD COLUMN "voucher_id" uuid;--> statement-breakpoint
ALTER TABLE "service_accounts" ADD COLUMN "framed_ip" text;--> statement-breakpoint
ALTER TABLE "service_accounts" ADD COLUMN "custom_fields" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "service_accounts" ADD COLUMN "external_ref" text;--> statement-breakpoint
ALTER TABLE "service_accounts" ADD COLUMN "source_system" text;--> statement-breakpoint
ALTER TABLE "sites" ADD COLUMN "custom_fields" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "access_voucher_attempts" ADD CONSTRAINT "access_voucher_attempts_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access_voucher_batches" ADD CONSTRAINT "access_voucher_batches_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access_voucher_batches" ADD CONSTRAINT "access_voucher_batches_plan_id_plans_id_fk" FOREIGN KEY ("plan_id") REFERENCES "public"."plans"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access_voucher_batches" ADD CONSTRAINT "access_voucher_batches_reseller_id_resellers_id_fk" FOREIGN KEY ("reseller_id") REFERENCES "public"."resellers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access_vouchers" ADD CONSTRAINT "access_vouchers_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access_vouchers" ADD CONSTRAINT "access_vouchers_batch_id_access_voucher_batches_id_fk" FOREIGN KEY ("batch_id") REFERENCES "public"."access_voucher_batches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access_vouchers" ADD CONSTRAINT "access_vouchers_reseller_id_resellers_id_fk" FOREIGN KEY ("reseller_id") REFERENCES "public"."resellers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access_vouchers" ADD CONSTRAINT "access_vouchers_redeemed_nas_id_nas_devices_id_fk" FOREIGN KEY ("redeemed_nas_id") REFERENCES "public"."nas_devices"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reseller_prices" ADD CONSTRAINT "reseller_prices_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reseller_prices" ADD CONSTRAINT "reseller_prices_reseller_id_resellers_id_fk" FOREIGN KEY ("reseller_id") REFERENCES "public"."resellers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reseller_prices" ADD CONSTRAINT "reseller_prices_plan_id_plans_id_fk" FOREIGN KEY ("plan_id") REFERENCES "public"."plans"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reseller_wallet_ledger" ADD CONSTRAINT "reseller_wallet_ledger_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reseller_wallet_ledger" ADD CONSTRAINT "reseller_wallet_ledger_reseller_id_resellers_id_fk" FOREIGN KEY ("reseller_id") REFERENCES "public"."resellers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reseller_wallet_ledger" ADD CONSTRAINT "reseller_wallet_ledger_payment_id_payments_id_fk" FOREIGN KEY ("payment_id") REFERENCES "public"."payments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "resellers" ADD CONSTRAINT "resellers_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "custom_field_definitions" ADD CONSTRAINT "custom_field_definitions_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_mappings" ADD CONSTRAINT "import_mappings_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_run_items" ADD CONSTRAINT "import_run_items_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_run_items" ADD CONSTRAINT "import_run_items_run_id_import_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."import_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_runs" ADD CONSTRAINT "import_runs_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "legacy_payments" ADD CONSTRAINT "legacy_payments_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "legacy_payments" ADD CONSTRAINT "legacy_payments_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "legacy_payments" ADD CONSTRAINT "legacy_payments_import_run_id_import_runs_id_fk" FOREIGN KEY ("import_run_id") REFERENCES "public"."import_runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "voucher_attempts_mac_idx" ON "access_voucher_attempts" USING btree ("tenant_id","mac","created_at");--> statement-breakpoint
CREATE INDEX "voucher_attempts_nas_idx" ON "access_voucher_attempts" USING btree ("tenant_id","nas_id","created_at");--> statement-breakpoint
CREATE INDEX "voucher_batches_tenant_idx" ON "access_voucher_batches" USING btree ("tenant_id","created_at");--> statement-breakpoint
CREATE INDEX "voucher_batches_reseller_idx" ON "access_voucher_batches" USING btree ("tenant_id","reseller_id");--> statement-breakpoint
CREATE UNIQUE INDEX "voucher_batches_client_key_uq" ON "access_voucher_batches" USING btree ("tenant_id","client_key") WHERE client_key is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "access_vouchers_code_uq" ON "access_vouchers" USING btree ("tenant_id","code_hash");--> statement-breakpoint
CREATE UNIQUE INDEX "access_vouchers_serial_uq" ON "access_vouchers" USING btree ("batch_id","serial");--> statement-breakpoint
CREATE UNIQUE INDEX "access_vouchers_sale_uq" ON "access_vouchers" USING btree ("tenant_id","sale_key") WHERE sale_key is not null;--> statement-breakpoint
CREATE INDEX "access_vouchers_batch_status_idx" ON "access_vouchers" USING btree ("tenant_id","batch_id","status");--> statement-breakpoint
CREATE INDEX "access_vouchers_reseller_idx" ON "access_vouchers" USING btree ("tenant_id","reseller_id","status");--> statement-breakpoint
CREATE INDEX "access_vouchers_macs_gin" ON "access_vouchers" USING gin ("bound_macs");--> statement-breakpoint
CREATE INDEX "reseller_ledger_reseller_idx" ON "reseller_wallet_ledger" USING btree ("tenant_id","reseller_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "reseller_ledger_payment_uq" ON "reseller_wallet_ledger" USING btree ("payment_id") WHERE payment_id is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "reseller_ledger_idem_uq" ON "reseller_wallet_ledger" USING btree ("tenant_id","idempotency_key") WHERE idempotency_key is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "resellers_tenant_phone_uq" ON "resellers" USING btree ("tenant_id","phone");--> statement-breakpoint
CREATE UNIQUE INDEX "resellers_tenant_ref_uq" ON "resellers" USING btree ("tenant_id","account_ref");--> statement-breakpoint
CREATE UNIQUE INDEX "custom_fields_tenant_key_uq" ON "custom_field_definitions" USING btree ("tenant_id","entity","key");--> statement-breakpoint
CREATE UNIQUE INDEX "import_mappings_name_uq" ON "import_mappings" USING btree ("tenant_id",lower("name"));--> statement-breakpoint
CREATE INDEX "import_runs_tenant_idx" ON "import_runs" USING btree ("tenant_id","created_at");--> statement-breakpoint
CREATE INDEX "legacy_payments_customer_idx" ON "legacy_payments" USING btree ("tenant_id","customer_id","paid_at");--> statement-breakpoint
CREATE UNIQUE INDEX "legacy_payments_ref_uq" ON "legacy_payments" USING btree ("tenant_id","source_system","external_ref") WHERE external_ref is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "customers_external_ref_uq" ON "customers" USING btree ("tenant_id","source_system","external_ref") WHERE external_ref is not null;--> statement-breakpoint
CREATE INDEX "customers_custom_fields_gin" ON "customers" USING gin ("custom_fields");--> statement-breakpoint
CREATE INDEX "payments_reseller_idx" ON "payments" USING btree ("tenant_id","reseller_id") WHERE reseller_id is not null;--> statement-breakpoint
CREATE INDEX "radius_sessions_voucher_idx" ON "radius_sessions" USING btree ("tenant_id","voucher_id") WHERE voucher_id is not null;--> statement-breakpoint
-- Reseller wallets are append-only: corrections are new entries, never edits. FK cascades
-- (tenant or reseller deleted) run at trigger depth >= 1 and are allowed.
CREATE OR REPLACE FUNCTION reseller_ledger_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'reseller_wallet_ledger is append-only';
END $$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS reseller_ledger_no_change ON reseller_wallet_ledger;
--> statement-breakpoint
CREATE TRIGGER reseller_ledger_no_change BEFORE UPDATE OR DELETE ON reseller_wallet_ledger
  FOR EACH ROW WHEN (pg_trigger_depth() = 0)
  EXECUTE FUNCTION reseller_ledger_append_only();
--> statement-breakpoint
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['resellers', 'reseller_wallet_ledger', 'reseller_prices', 'access_voucher_batches', 'access_vouchers', 'access_voucher_attempts',
                           'custom_field_definitions', 'import_mappings', 'import_runs', 'import_run_items', 'legacy_payments'] LOOP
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
  ('resellers.view','sales','View resellers','See resellers, their wallets, stock and sales.'),
  ('resellers.manage','sales','Manage resellers','Add resellers, set prices and credit, top up or pay out wallets.'),
  ('customers.import','customers','Import customers','Bulk-import customers and history from another system, and undo an import.'),
  ('access_codes.view','sales','View Wi-Fi vouchers','See voucher batches, stock and redemptions (not the codes).'),
  ('access_codes.manage','sales','Manage Wi-Fi vouchers','Generate, print, export, sell and void Wi-Fi access vouchers.')
ON CONFLICT (code) DO UPDATE SET module = EXCLUDED.module, label = EXCLUDED.label, description = EXCLUDED.description;
--> statement-breakpoint
-- Existing workspaces: preset roles gain the new codes they hold in PRESET_ROLES.
INSERT INTO staff_role_permissions (tenant_id, role_id, permission_code)
SELECT r.tenant_id, r.id, p.code
FROM staff_roles r
JOIN (VALUES ('super_admin','resellers.view'), ('super_admin','resellers.manage'), ('super_admin','customers.import'),
             ('super_admin','access_codes.view'), ('super_admin','access_codes.manage'),
             ('marketing','resellers.view'), ('marketing','resellers.manage'), ('marketing','access_codes.view'), ('marketing','access_codes.manage'),
             ('accounting','resellers.view'), ('accounting','access_codes.view')) AS p(slug, code)
  ON p.slug = r.slug
WHERE r.is_preset
ON CONFLICT DO NOTHING;
