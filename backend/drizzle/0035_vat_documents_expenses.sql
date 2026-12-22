-- VAT for ISPs that are registered, invoices and quotes the ISP writes itself (installation fees,
-- equipment, corporate links), and the ISP's own expenses next to what it pays NetPort.
SELECT set_config('app.bypass_rls','on',false);--> statement-breakpoint
ALTER TABLE "tenant_settings" ADD COLUMN IF NOT EXISTS "vat_enabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "tenant_settings" ADD COLUMN IF NOT EXISTS "vat_rate_bp" integer DEFAULT 1600 NOT NULL;--> statement-breakpoint
ALTER TABLE "tenant_settings" ADD COLUMN IF NOT EXISTS "prices_include_vat" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "tenant_settings" ADD COLUMN IF NOT EXISTS "kra_pin" text;--> statement-breakpoint
ALTER TABLE "tenant_settings" ADD COLUMN IF NOT EXISTS "invoice_footer" text;--> statement-breakpoint
ALTER TABLE "tenant_settings" DROP CONSTRAINT IF EXISTS "tenant_settings_vat_rate_ck";--> statement-breakpoint
ALTER TABLE "tenant_settings" ADD CONSTRAINT "tenant_settings_vat_rate_ck" CHECK (vat_rate_bp between 0 and 5000);--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN IF NOT EXISTS "tax_rate_bp" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN IF NOT EXISTS "tax_amount" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
-- Every subscriber invoice, whichever code path issues it, records the VAT inside its amount at
-- the rate in force when it was issued (package prices are what the customer pays: VAT-inclusive).
CREATE OR REPLACE FUNCTION invoices_apply_vat() RETURNS trigger LANGUAGE plpgsql AS $fn$
DECLARE rate integer;
BEGIN
  IF TG_OP = 'INSERT' THEN
    SELECT CASE WHEN s.vat_enabled THEN s.vat_rate_bp ELSE 0 END INTO rate FROM tenant_settings s WHERE s.tenant_id = NEW.tenant_id;
    NEW.tax_rate_bp := coalesce(rate, 0);
  END IF;
  NEW.tax_amount := CASE WHEN NEW.tax_rate_bp > 0 THEN round(NEW.amount::numeric * NEW.tax_rate_bp / (10000 + NEW.tax_rate_bp))::int ELSE 0 END;
  RETURN NEW;
END
$fn$;--> statement-breakpoint
DROP TRIGGER IF EXISTS "invoices_apply_vat_trg" ON "invoices";--> statement-breakpoint
CREATE TRIGGER "invoices_apply_vat_trg" BEFORE INSERT OR UPDATE OF "amount" ON "invoices" FOR EACH ROW EXECUTE FUNCTION invoices_apply_vat();--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "sales_documents" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL REFERENCES "tenants"("id") ON DELETE cascade,
  "kind" text NOT NULL,
  "number" text NOT NULL,
  "status" text DEFAULT 'draft' NOT NULL,
  "customer_id" uuid REFERENCES "customers"("id") ON DELETE set null,
  "bill_to" jsonb NOT NULL,
  "issue_date" date NOT NULL,
  "due_date" date,
  "lines" jsonb NOT NULL,
  "prices_include_tax" boolean DEFAULT true NOT NULL,
  "tax_rate_bp" integer DEFAULT 0 NOT NULL,
  "subtotal" integer NOT NULL,
  "tax_amount" integer NOT NULL,
  "total" integer NOT NULL,
  "amount_paid" integer DEFAULT 0 NOT NULL,
  "notes" text,
  "source_quote_id" uuid REFERENCES "sales_documents"("id") ON DELETE set null,
  "created_by_id" uuid REFERENCES "staff_users"("id") ON DELETE set null,
  "sent_at" timestamp with time zone,
  "paid_at" timestamp with time zone,
  "voided_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "sales_documents_kind_ck" CHECK (kind in ('invoice', 'quote')),
  CONSTRAINT "sales_documents_status_ck" CHECK (status in ('draft', 'sent', 'paid', 'void', 'accepted', 'declined', 'converted')),
  CONSTRAINT "sales_documents_money_ck" CHECK (subtotal >= 0 and tax_amount >= 0 and total >= 0 and amount_paid >= 0)
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "sales_documents_number_uq" ON "sales_documents" USING btree ("tenant_id","kind","number");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "sales_documents_list_idx" ON "sales_documents" USING btree ("tenant_id","kind","issue_date" DESC);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "sales_documents_customer_idx" ON "sales_documents" USING btree ("customer_id") WHERE customer_id is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "sales_documents_source_idx" ON "sales_documents" USING btree ("source_quote_id") WHERE source_quote_id is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "sales_documents_created_by_idx" ON "sales_documents" USING btree ("created_by_id") WHERE created_by_id is not null;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "expenses" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL REFERENCES "tenants"("id") ON DELETE cascade,
  "spent_on" date NOT NULL,
  "category" text NOT NULL,
  "vendor" text,
  "description" text NOT NULL,
  "amount" integer NOT NULL,
  "tax_amount" integer DEFAULT 0 NOT NULL,
  "reference" text,
  "created_by_id" uuid REFERENCES "staff_users"("id") ON DELETE set null,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "expenses_amount_ck" CHECK (amount > 0 and tax_amount >= 0 and tax_amount <= amount)
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "expenses_tenant_date_idx" ON "expenses" USING btree ("tenant_id","spent_on" DESC);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "expenses_created_by_idx" ON "expenses" USING btree ("created_by_id") WHERE created_by_id is not null;--> statement-breakpoint
-- Team performance groups tickets by assignee and resolution time.
CREATE INDEX IF NOT EXISTS "tickets_assignee_resolved_idx" ON "tickets" USING btree ("tenant_id","assigned_to_id","resolved_at") WHERE assigned_to_id is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "jobs_assignee_done_idx" ON "jobs" USING btree ("tenant_id","completed_at") WHERE status = 'done' and assignee_id is not null;--> statement-breakpoint
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['sales_documents','expenses'] LOOP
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
  ('invoices.manage', 'finance', 'Write invoices and quotes', 'Create, edit, send and mark paid the invoices and quotes you write yourself (installation, equipment, corporate links).'),
  ('expenses.manage', 'finance', 'Record expenses',           'Add, edit and remove business expenses. Seeing them needs See finance.')
ON CONFLICT (code) DO UPDATE SET module = EXCLUDED.module, label = EXCLUDED.label, description = EXCLUDED.description;
--> statement-breakpoint
INSERT INTO staff_role_permissions (tenant_id, role_id, permission_code)
SELECT r.tenant_id, r.id, p.code
FROM staff_roles r
JOIN (VALUES ('super_admin', 'invoices.manage'), ('super_admin', 'expenses.manage'), ('accounting', 'invoices.manage'), ('accounting', 'expenses.manage')) AS p(slug, code) ON p.slug = r.slug
WHERE r.is_preset
ON CONFLICT DO NOTHING;
--> statement-breakpoint
-- Custom roles that could change business settings and see finance keep full control of the money side.
INSERT INTO staff_role_permissions (tenant_id, role_id, permission_code)
SELECT DISTINCT a.tenant_id, a.role_id, c.code
FROM staff_role_permissions a
JOIN staff_role_permissions b ON b.role_id = a.role_id AND b.permission_code = 'finance.view'
CROSS JOIN (VALUES ('invoices.manage'), ('expenses.manage')) AS c(code)
WHERE a.permission_code = 'settings.manage'
ON CONFLICT DO NOTHING;
