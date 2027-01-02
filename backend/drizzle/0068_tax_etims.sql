-- Tax invoices through KRA's eTIMS. Everything starts hidden and off: only NetPort's owner sees it until
-- they open a later stage. Only adds: the version before this one does not know these tables.
SET lock_timeout = '5s';--> statement-breakpoint
SELECT set_config('app.bypass_rls', 'on', false);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "tax_stage" (
  "id" text PRIMARY KEY DEFAULT 'main' NOT NULL,
  "stage" text NOT NULL DEFAULT 'hidden',
  "paused" boolean NOT NULL DEFAULT false,
  "pause_reason" text,
  "paused_at" timestamp with time zone,
  "first_week_limit" integer NOT NULL DEFAULT 100,
  "updated_at" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "tax_stage_one_ck" CHECK ("id" = 'main'),
  CONSTRAINT "tax_stage_ck" CHECK ("stage" IN ('hidden','practice','netport','chosen','all')),
  CONSTRAINT "tax_stage_limit_ck" CHECK ("first_week_limit" BETWEEN 1 AND 100000)
);--> statement-breakpoint
INSERT INTO "tax_stage" ("id") VALUES ('main') ON CONFLICT DO NOTHING;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "tax_stage_log" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "what" text NOT NULL,
  "from_value" text,
  "to_value" text NOT NULL,
  "reason" text NOT NULL,
  "missing" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "by_name" text NOT NULL,
  "created_at" timestamp with time zone NOT NULL DEFAULT now()
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "tax_proofs" (
  "key" text PRIMARY KEY NOT NULL,
  "confirmed" boolean NOT NULL,
  "note" text NOT NULL,
  "by_name" text NOT NULL,
  "updated_at" timestamp with time zone NOT NULL DEFAULT now()
);--> statement-breakpoint
-- Whoever issues tax invoices: NetPort itself and the practice seller (no ISP), or one ISP.
CREATE TABLE IF NOT EXISTS "tax_sellers" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid REFERENCES "tenants"("id") ON DELETE CASCADE,
  "kind" text NOT NULL,
  "allowed" boolean NOT NULL DEFAULT false,
  "mode" text NOT NULL DEFAULT 'off',
  "start_date" date,
  "kra_pin" text,
  "registered_name" text,
  "address" text,
  "branch" text,
  "vat_registered" boolean,
  "charges_excise" boolean,
  "excise_cleared" boolean NOT NULL DEFAULT false,
  "hotspot_sales" text,
  "environment" text,
  "api_key_enc" text,
  "api_key_last4" text,
  "callback_token" text NOT NULL DEFAULT replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''),
  "connected_at" timestamp with time zone,
  "connected_name" text,
  "connection_problem" text,
  "connection_problem_at" timestamp with time zone,
  "steps" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "number_prefix" text NOT NULL,
  "next_number" integer NOT NULL DEFAULT 1,
  "first_live_at" timestamp with time zone,
  "first_approved_at" timestamp with time zone,
  "first_approved_by" text,
  "rest_until" timestamp with time zone,
  "failed_tries" integer NOT NULL DEFAULT 0,
  "told_at" timestamp with time zone,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "tax_sellers_kind_ck" CHECK ("kind" IN ('netport','practice','isp') AND (("kind" = 'isp') = ("tenant_id" IS NOT NULL))),
  CONSTRAINT "tax_sellers_mode_ck" CHECK ("mode" IN ('off','automatic','by_hand') AND ("mode" = 'off' OR "start_date" IS NOT NULL)),
  CONSTRAINT "tax_sellers_env_ck" CHECK ("environment" IS NULL OR "environment" IN ('test','live')),
  CONSTRAINT "tax_sellers_hotspot_ck" CHECK ("hotspot_sales" IS NULL OR "hotspot_sales" IN ('each','leave_out')),
  CONSTRAINT "tax_sellers_pin_ck" CHECK ("kra_pin" IS NULL OR "kra_pin" ~ '^[AP][0-9]{9}[A-Z]$')
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "tax_sellers_isp_uq" ON "tax_sellers" ("tenant_id") WHERE "tenant_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "tax_sellers_own_uq" ON "tax_sellers" ("kind") WHERE "tenant_id" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "tax_sellers_callback_uq" ON "tax_sellers" ("callback_token");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "tax_lines" (
  "seller_id" uuid NOT NULL REFERENCES "tax_sellers"("id") ON DELETE CASCADE,
  "tenant_id" uuid REFERENCES "tenants"("id") ON DELETE CASCADE,
  "line_key" text NOT NULL,
  "tax_code" text NOT NULL,
  "class_code" text NOT NULL,
  "confirmed_by" text NOT NULL,
  "confirmed_at" timestamp with time zone NOT NULL DEFAULT now(),
  PRIMARY KEY ("seller_id","line_key"),
  CONSTRAINT "tax_lines_code_ck" CHECK ("tax_code" IN ('A','B','C','D','E'))
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "tax_lines_tenant_id_fk_idx" ON "tax_lines" ("tenant_id");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "tax_practice_runs" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "status" text NOT NULL DEFAULT 'running',
  "payments" integer NOT NULL,
  "results" jsonb,
  "by_name" text NOT NULL,
  "started_at" timestamp with time zone NOT NULL DEFAULT now(),
  "finished_at" timestamp with time zone,
  CONSTRAINT "tax_practice_runs_status_ck" CHECK ("status" IN ('running','passed','failed'))
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "tax_practice_runs_one_uq" ON "tax_practice_runs" ("status") WHERE "status" = 'running';--> statement-breakpoint
-- What the made-up KRA of a practice run has accepted: a second count, kept apart from our own.
CREATE TABLE IF NOT EXISTS "tax_practice_receipts" (
  "run_id" uuid NOT NULL REFERENCES "tax_practice_runs"("id") ON DELETE CASCADE,
  "reference" text NOT NULL,
  "id" text NOT NULL,
  "kind" text NOT NULL,
  "original_id" text,
  "amount_cents" bigint NOT NULL,
  "tax_cents" bigint NOT NULL,
  "sale_date" date NOT NULL,
  "ready_at" timestamp with time zone NOT NULL,
  PRIMARY KEY ("run_id","reference")
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "tax_documents" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid REFERENCES "tenants"("id") ON DELETE CASCADE,
  "seller_id" uuid NOT NULL REFERENCES "tax_sellers"("id") ON DELETE CASCADE,
  "environment" text NOT NULL,
  "kind" text NOT NULL,
  "number" text NOT NULL,
  "source_key" text NOT NULL,
  "payment_id" uuid REFERENCES "payments"("id"),
  "platform_payment_id" uuid REFERENCES "platform_payments"("id") ON DELETE SET NULL,
  "buyer_tenant_id" uuid REFERENCES "tenants"("id") ON DELETE SET NULL,
  "customer_id" uuid REFERENCES "customers"("id") ON DELETE SET NULL,
  "run_id" uuid REFERENCES "tax_practice_runs"("id") ON DELETE CASCADE,
  "original_id" uuid REFERENCES "tax_documents"("id"),
  "reason" text,
  "sold_at" timestamp with time zone NOT NULL,
  "line_key" text NOT NULL,
  "description" text NOT NULL,
  "price_cents" bigint NOT NULL,
  "discount_cents" bigint NOT NULL DEFAULT 0,
  "amount_cents" bigint NOT NULL,
  "tax_code" text,
  "class_code" text,
  "tax_cents" bigint,
  "pay_code" text NOT NULL,
  "buyer_name" text,
  "buyer_pin" text,
  "seller_name" text,
  "seller_pin" text,
  "seller_address" text,
  "status" text NOT NULL DEFAULT 'waiting',
  "problem" text,
  "tries" integer NOT NULL DEFAULT 0,
  "next_try_at" timestamp with time zone NOT NULL DEFAULT now(),
  "claimed_until" timestamp with time zone,
  "unsure" boolean NOT NULL DEFAULT false,
  "first_sent_at" timestamp with time zone,
  "provider_id" text,
  "by_hand" boolean NOT NULL DEFAULT false,
  "kra_number" text,
  "kra_serial" text,
  "kra_signature" text,
  "kra_internal" text,
  "kra_url" text,
  "accepted_at" timestamp with time zone,
  "amount_differs" boolean NOT NULL DEFAULT false,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "tax_documents_env_ck" CHECK ("environment" IN ('practice','test','live')),
  CONSTRAINT "tax_documents_kind_ck" CHECK ("kind" IN ('invoice','credit_note') AND (("kind" = 'credit_note') = ("original_id" IS NOT NULL))),
  CONSTRAINT "tax_documents_status_ck" CHECK ("status" IN ('needs_details','waiting','sent','accepted','refused','by_hand')),
  CONSTRAINT "tax_documents_money_ck" CHECK ("amount_cents" > 0 AND "discount_cents" >= 0 AND "price_cents" = "amount_cents" + "discount_cents" AND ("tax_cents" IS NULL OR "tax_cents" BETWEEN 0 AND "amount_cents")),
  CONSTRAINT "tax_documents_code_ck" CHECK ("tax_code" IS NULL OR "tax_code" IN ('A','B','C','D','E')),
  CONSTRAINT "tax_documents_ready_ck" CHECK ("status" = 'needs_details' OR ("tax_code" IS NOT NULL AND "class_code" IS NOT NULL AND "tax_cents" IS NOT NULL))
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "tax_documents_source_uq" ON "tax_documents" ("seller_id","source_key");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "tax_documents_number_uq" ON "tax_documents" ("seller_id","number");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "tax_documents_due_idx" ON "tax_documents" ("seller_id","next_try_at") WHERE "status" IN ('waiting','sent');--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "tax_documents_list_idx" ON "tax_documents" ("seller_id","environment","sold_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "tax_documents_open_idx" ON "tax_documents" ("seller_id","status") WHERE "status" <> 'accepted';--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "tax_documents_tenant_id_fk_idx" ON "tax_documents" ("tenant_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "tax_documents_payment_id_fk_idx" ON "tax_documents" ("payment_id") WHERE "payment_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "tax_documents_platform_payment_id_fk_idx" ON "tax_documents" ("platform_payment_id") WHERE "platform_payment_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "tax_documents_buyer_tenant_id_fk_idx" ON "tax_documents" ("buyer_tenant_id","sold_at") WHERE "buyer_tenant_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "tax_documents_customer_id_fk_idx" ON "tax_documents" ("customer_id","sold_at") WHERE "customer_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "tax_documents_run_id_fk_idx" ON "tax_documents" ("run_id") WHERE "run_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "tax_documents_original_id_fk_idx" ON "tax_documents" ("original_id") WHERE "original_id" IS NOT NULL;--> statement-breakpoint
-- Each night: what was paid against what KRA has.
CREATE TABLE IF NOT EXISTS "tax_day_checks" (
  "seller_id" uuid NOT NULL REFERENCES "tax_sellers"("id") ON DELETE CASCADE,
  "tenant_id" uuid REFERENCES "tenants"("id") ON DELETE CASCADE,
  "day" date NOT NULL,
  "payments" integer NOT NULL,
  "invoices" integer NOT NULL,
  "credit_notes" integer NOT NULL,
  "paid_cents" bigint NOT NULL,
  "invoiced_cents" bigint NOT NULL,
  "credited_cents" bigint NOT NULL,
  "with_provider" boolean NOT NULL,
  "differences" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "checked_at" timestamp with time zone NOT NULL DEFAULT now(),
  PRIMARY KEY ("seller_id","day")
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "tax_day_checks_tenant_id_fk_idx" ON "tax_day_checks" ("tenant_id");--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN IF NOT EXISTS "kra_pin" text;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "payments_credited_idx" ON "payments" ("tenant_id","credited_at") WHERE "credited_at" IS NOT NULL;--> statement-breakpoint
-- The one rule for who may know that this exists. Every door asks it: sign-in, menu, routes and jobs.
-- A real ISP that already sent real invoices keeps access when a stage is closed again, for corrections.
CREATE OR REPLACE FUNCTION tax_open(isp uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT coalesce((
    SELECT t.demo_since IS NULL AND (
      g.stage = 'all'
      OR (g.stage = 'chosen' AND coalesce(s.allowed, false))
      OR s.first_live_at IS NOT NULL)
    FROM tax_stage g CROSS JOIN tenants t LEFT JOIN tax_sellers s ON s.tenant_id = t.id
    WHERE g.id = 'main' AND t.id = isp), false)
$$;--> statement-breakpoint
-- A document sent to KRA is never edited or deleted. A mistake gets a credit note.
CREATE OR REPLACE FUNCTION tax_document_kept() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  owner_role name := (SELECT pg_get_userbyid(relowner) FROM pg_class WHERE oid = TG_RELID);
  by_key boolean := pg_trigger_depth() > 1 AND current_user = owner_role;
  fixed text[] := ARRAY['id','tenant_id','seller_id','environment','kind','number','source_key','payment_id','run_id','original_id','sold_at','amount_cents'];
  sent_too text[] := ARRAY['line_key','description','price_cents','discount_cents','tax_code','class_code','tax_cents','buyer_name','buyer_pin','seller_name','seller_pin','seller_address'];
  k text;
  o jsonb := to_jsonb(OLD);
  n jsonb;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.environment = 'practice' OR (by_key AND (session_user = owner_role OR OLD.tenant_id::text = current_setting('app.erase_isp', true))) THEN RETURN OLD; END IF;
    RAISE EXCEPTION 'A tax document cannot be deleted: issue a credit note instead';
  END IF;
  n := to_jsonb(NEW);
  FOREACH k IN ARRAY fixed LOOP
    IF o->k IS DISTINCT FROM n->k THEN RAISE EXCEPTION 'A tax document keeps its %', k; END IF;
  END LOOP;
  IF OLD.status IN ('sent','accepted') THEN
    FOREACH k IN ARRAY sent_too LOOP
      IF o->k IS DISTINCT FROM n->k THEN RAISE EXCEPTION 'A tax document that was sent keeps its %', k; END IF;
    END LOOP;
  END IF;
  IF OLD.status = 'accepted' AND (NEW.status <> 'accepted' OR (NOT OLD.by_hand AND (o->'kra_number' IS DISTINCT FROM n->'kra_number' OR o->'kra_url' IS DISTINCT FROM n->'kra_url'))) THEN
    RAISE EXCEPTION 'An accepted tax document cannot be changed: issue a credit note instead';
  END IF;
  RETURN NEW;
END $$;--> statement-breakpoint
DROP TRIGGER IF EXISTS tax_document_kept ON "tax_documents";--> statement-breakpoint
CREATE TRIGGER tax_document_kept BEFORE UPDATE OR DELETE ON "tax_documents" FOR EACH ROW EXECUTE FUNCTION tax_document_kept();--> statement-breakpoint
DROP TRIGGER IF EXISTS same_isp_links ON "tax_documents";--> statement-breakpoint
CREATE TRIGGER same_isp_links BEFORE INSERT OR UPDATE OF tenant_id, payment_id, customer_id ON "tax_documents" FOR EACH ROW EXECUTE FUNCTION same_isp_links('payment_id','payments','customer_id','customers');--> statement-breakpoint
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['tax_sellers','tax_lines','tax_documents','tax_day_checks'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', t);
    -- tenant_id is empty for NetPort's own rows, so this is the form that hides them from every ISP.
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (app_rls_bypass() OR tenant_id = app_current_tenant()) WITH CHECK (app_rls_bypass() OR tenant_id = app_current_tenant())', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['tax_stage','tax_stage_log','tax_proofs','tax_practice_runs','tax_practice_receipts'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS platform_only ON %I', t);
    EXECUTE format('CREATE POLICY platform_only ON %I USING (app_rls_bypass()) WITH CHECK (app_rls_bypass())', t);
  END LOOP;
  -- tax_open() runs in an ISP's own scope and must read the stage there.
  DROP POLICY IF EXISTS stage_readable ON tax_stage;
  CREATE POLICY stage_readable ON tax_stage FOR SELECT USING (true);
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'netport_app') THEN
    GRANT SELECT, INSERT, UPDATE ON tax_stage, tax_proofs, tax_sellers, tax_practice_receipts, tax_day_checks TO netport_app;
    GRANT SELECT, INSERT, UPDATE, DELETE ON tax_lines, tax_documents, tax_practice_runs TO netport_app;
    GRANT SELECT, INSERT ON tax_stage_log TO netport_app;
    REVOKE UPDATE, DELETE ON tax_stage_log FROM netport_app;
  END IF;
END $$;--> statement-breakpoint
-- Never offered on the Roles screen, and never sent to a browser, while tax_open() says no.
INSERT INTO permissions (code, module, label, description) VALUES
  ('tax.view', 'finance', 'See tax invoices', 'Tax invoices sent to KRA, their state, and the file for the accountant.'),
  ('tax.manage', 'finance', 'Manage tax & eTIMS', 'Business details for KRA, the connection, tax codes of packages, and switching tax invoices on or off.')
ON CONFLICT (code) DO UPDATE SET module = EXCLUDED.module, label = EXCLUDED.label, description = EXCLUDED.description;--> statement-breakpoint
INSERT INTO staff_role_permissions (tenant_id, role_id, permission_code)
SELECT r.tenant_id, r.id, p.code FROM staff_roles r
JOIN (VALUES ('super_admin','tax.view'), ('super_admin','tax.manage'), ('accounting','tax.view'), ('accounting','tax.manage')) AS p(slug, code) ON p.slug = r.slug
WHERE r.is_preset
ON CONFLICT DO NOTHING;--> statement-breakpoint
SELECT set_config('app.bypass_rls', '', false);--> statement-breakpoint
RESET lock_timeout;
