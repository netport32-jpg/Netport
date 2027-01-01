-- Permanent money records, a second person for large credit, and closing an ISP account.
-- Only adds. The version before this one keeps working: it never changes or removes the lines
-- protected here, except when it undoes an import (allowed below) or erases an ISP (off by default).
--
-- Switch the protection off in an emergency, signed in as the database owner:
--   one correction: BEGIN; SELECT set_config('app.records_unlock', 'why', true); UPDATE ...; COMMIT;
--   one table:      ALTER TABLE customer_credits DISABLE TRIGGER money_record_fixed;
--                   GRANT UPDATE, DELETE ON customer_credits TO netport_app;
--   back on:        ALTER TABLE customer_credits ENABLE TRIGGER money_record_fixed;
--                   REVOKE UPDATE, DELETE ON customer_credits FROM netport_app;
SELECT set_config('app.bypass_rls', 'on', false);--> statement-breakpoint
-- Waiting for a busy table would also hold up everyone behind this: rather fail, and release again.
SELECT set_config('lock_timeout', '15s', true);--> statement-breakpoint

-- Large credit --------------------------------------------------------------------------------
ALTER TABLE "tenant_settings" ADD COLUMN IF NOT EXISTS "staff_credit_daily_limit" integer NOT NULL DEFAULT 5000;--> statement-breakpoint
ALTER TABLE "customer_credits" ADD COLUMN IF NOT EXISTS "approval_id" uuid;--> statement-breakpoint
ALTER TABLE "customer_credits" ADD COLUMN IF NOT EXISTS "request_key" uuid;--> statement-breakpoint
-- One approval gives the credit once, and one click is one line, however often it arrives.
CREATE UNIQUE INDEX IF NOT EXISTS "customer_credits_approval_uq" ON "customer_credits" ("approval_id") WHERE "approval_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "customer_credits_request_uq" ON "customer_credits" ("tenant_id","request_key") WHERE "request_key" IS NOT NULL;--> statement-breakpoint
-- What one person gave today.
CREATE INDEX IF NOT EXISTS "customer_credits_given_idx" ON "customer_credits" ("created_by_id","created_at") WHERE "request_key" IS NOT NULL;--> statement-breakpoint

-- Closing an ISP account ----------------------------------------------------------------------
ALTER TABLE "tenants" ADD COLUMN IF NOT EXISTS "closing_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN IF NOT EXISTS "closed_at" timestamp with time zone;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "isp_closing_requests" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenant_id" uuid NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
  "status" text NOT NULL DEFAULT 'waiting',
  "reason" text,
  "requested_by_id" uuid REFERENCES "staff_users"("id") ON DELETE SET NULL,
  "requested_by_name" text NOT NULL,
  "closes_at" timestamp with time zone NOT NULL,
  "export_until" timestamp with time zone NOT NULL,
  "ended_at" timestamp with time zone,
  "ended_by_name" text,
  "ended_note" text,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "isp_closing_requests_status_ck" CHECK ("status" IN ('waiting','cancelled','closed','reopened'))
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "isp_closing_requests_one_uq" ON "isp_closing_requests" ("tenant_id") WHERE "status" IN ('waiting','closed');--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "isp_closing_requests_requested_by_id_fk_idx" ON "isp_closing_requests" ("requested_by_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "isp_closing_requests_due_idx" ON "isp_closing_requests" ("closes_at") WHERE "status" = 'waiting';--> statement-breakpoint
ALTER TABLE "isp_closing_requests" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "isp_closing_requests" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
DROP POLICY IF EXISTS tenant_isolation ON "isp_closing_requests";--> statement-breakpoint
CREATE POLICY tenant_isolation ON "isp_closing_requests" USING (tenant_id >= app_rls_lo() AND tenant_id <= app_rls_hi()) WITH CHECK (tenant_id >= app_rls_lo() AND tenant_id <= app_rls_hi());--> statement-breakpoint

-- Money records that are only added to ----------------------------------------------------------
-- Used two ways: BEFORE UPDATE OR DELETE on lines that never change, and BEFORE DELETE on rows
-- whose status moves on (payments, bills) but which are never removed. Removing is possible only
--   * by a person signed in as the database owner (for the lines that never change: after saying why),
--   * together with a whole ISP, by the erase job, which names that ISP in app.erase_isp,
--   * when an import is undone within a day: what it typed in for a customer who never paid. That
--     was never money received; each removed line is written to the audit log.
-- The last two only ever arrive through a foreign key, one trigger level deeper.
CREATE OR REPLACE FUNCTION money_record_fixed() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  owner_role name := (SELECT pg_get_userbyid(relowner) FROM pg_class WHERE oid = TG_RELID);
  by_owner boolean := session_user = owner_role;
  by_key boolean := pg_trigger_depth() > 1 AND current_user = owner_role;
  line jsonb := to_jsonb(OLD);
BEGIN
  IF by_owner AND (by_key OR TG_NARGS > 0 OR coalesce(current_setting('app.records_unlock', true), '') <> '') THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;
  IF by_key AND TG_OP = 'UPDATE' THEN
    RETURN NEW; -- a foreign key that empties a link, such as the staff member who was removed
  END IF;
  IF by_key AND line->>'tenant_id' = current_setting('app.erase_isp', true) THEN
    RETURN OLD;
  END IF;
  IF by_key AND line->>'customer_id' IS NOT NULL
     AND coalesce(line->>'payment_id', line->>'invoice_id', line->>'reversal_id', line->>'decision_id') IS NULL
     AND (TG_TABLE_NAME <> 'invoices' OR line->>'status' <> 'paid')
     AND EXISTS (
       SELECT 1 FROM import_run_items i JOIN import_runs r ON r.id = i.run_id
       WHERE i.entity = 'customer' AND i.entity_id = (line->>'customer_id')::uuid AND r.created_at > now() - interval '25 hours')
  THEN
    INSERT INTO audit_logs (tenant_id, scope, actor_type, actor_name, action, target_type, target_id, metadata)
    VALUES ((line->>'tenant_id')::uuid, 'tenant', 'system', 'Import undone', 'records.import_line_removed', 'customer', line->>'customer_id',
      jsonb_build_object('table', TG_TABLE_NAME, 'id', line->>'id', 'amount', line->'amount', 'kind', line->>'kind'));
    RETURN OLD;
  END IF;
  RAISE EXCEPTION '% cannot be %: add a new line instead', TG_TABLE_NAME, CASE TG_OP WHEN 'DELETE' THEN 'deleted' ELSE 'changed' END;
END $$;--> statement-breakpoint
-- An ISP goes only through the erase job or by the database owner, and it is always written down.
CREATE OR REPLACE FUNCTION isp_removal_logged() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF session_user <> (SELECT pg_get_userbyid(relowner) FROM pg_class WHERE oid = TG_RELID)
     AND coalesce(current_setting('app.erase_isp', true), '') <> OLD.id::text THEN
    RAISE EXCEPTION 'An ISP is removed only by the erase job';
  END IF;
  INSERT INTO audit_logs (tenant_id, scope, actor_type, actor_name, action, target_type, target_id, metadata)
  VALUES (NULL, 'platform', 'system', session_user, 'isp.removed', 'tenant', OLD.id::text, jsonb_build_object('name', OLD.name, 'slug', OLD.slug, 'status', OLD.status));
  RETURN OLD;
END $$;--> statement-breakpoint

-- A payment, bill, credit or package of one ISP never points at a customer, payment or bill of
-- another. Checked when a row is added or the link changes; older rows are left as they are.
-- Arguments: pairs of column and table.
CREATE OR REPLACE FUNCTION same_isp_links() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  now_row jsonb := to_jsonb(NEW);
  old_row jsonb := CASE WHEN TG_OP = 'UPDATE' THEN to_jsonb(OLD) END;
  ref text;
  found_isp uuid;
BEGIN
  FOR i IN 0 .. TG_NARGS - 1 BY 2 LOOP
    ref := now_row->>TG_ARGV[i];
    CONTINUE WHEN ref IS NULL OR (TG_OP = 'UPDATE' AND ref = old_row->>TG_ARGV[i] AND NEW.tenant_id = OLD.tenant_id);
    EXECUTE format('SELECT tenant_id FROM %I WHERE id = $1', TG_ARGV[i + 1]) INTO found_isp USING ref::uuid;
    IF found_isp IS DISTINCT FROM NEW.tenant_id THEN
      RAISE EXCEPTION '%.% does not belong to this ISP', TG_TABLE_NAME, TG_ARGV[i] USING ERRCODE = 'foreign_key_violation';
    END IF;
  END LOOP;
  RETURN NEW;
END $$;--> statement-breakpoint
DO $$
DECLARE
  t text;
  l text[];
BEGIN
  FOREACH t IN ARRAY ARRAY['customer_credits','payment_events','audit_logs','tenant_message_ledger','assistant_ledger','service_extensions'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS money_record_fixed ON %I', t);
    EXECUTE format('CREATE TRIGGER money_record_fixed BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION money_record_fixed()', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['payments','invoices','reversal_requests','mpesa_callbacks','platform_invoices','platform_payments'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS money_record_kept ON %I', t);
    EXECUTE format('CREATE TRIGGER money_record_kept BEFORE DELETE ON %I FOR EACH ROW EXECUTE FUNCTION money_record_fixed(''delete'')', t);
  END LOOP;
  DROP TRIGGER IF EXISTS isp_removal_logged ON tenants;
  CREATE TRIGGER isp_removal_logged BEFORE DELETE ON tenants FOR EACH ROW EXECUTE FUNCTION isp_removal_logged();

  FOREACH l SLICE 1 IN ARRAY ARRAY[
    ['customer_credits',  'customer_id, payment_id, invoice_id, reversal_id, decision_id', '''customer_id'',''customers'',''payment_id'',''payments'',''invoice_id'',''invoices'',''reversal_id'',''reversal_requests'',''decision_id'',''payment_decisions'''],
    ['payments',          'customer_id, invoice_id',                  '''customer_id'',''customers'',''invoice_id'',''invoices'''],
    ['payment_events',    'payment_id',                               '''payment_id'',''payments'''],
    ['reversal_requests', 'payment_id',                               '''payment_id'',''payments'''],
    ['payment_decisions', 'payment_id, related_payment_id',           '''payment_id'',''payments'',''related_payment_id'',''payments'''],
    ['invoices',          'customer_id, subscription_id, plan_id',    '''customer_id'',''customers'',''subscription_id'',''subscriptions'',''plan_id'',''plans'''],
    ['subscriptions',     'customer_id, plan_id',                     '''customer_id'',''customers'',''plan_id'',''plans'''],
    ['service_extensions','customer_id, subscription_id',             '''customer_id'',''customers'',''subscription_id'',''subscriptions''']
  ] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS same_isp_links ON %I', l[1]);
    EXECUTE format('CREATE TRIGGER same_isp_links BEFORE INSERT OR UPDATE OF tenant_id, %s ON %I FOR EACH ROW EXECUTE FUNCTION same_isp_links(%s)', l[2], l[1], l[3]);
  END LOOP;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'netport_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON isp_closing_requests TO netport_app;
    -- Also refused by the triggers above. scripts/app-db-role.js repeats this on every release.
    REVOKE UPDATE, DELETE ON customer_credits, payment_events, audit_logs, tenant_message_ledger, assistant_ledger, service_extensions FROM netport_app;
    REVOKE DELETE ON payments, invoices, reversal_requests, mpesa_callbacks, platform_invoices, platform_payments FROM netport_app;
  END IF;
END $$;--> statement-breakpoint
RESET lock_timeout;--> statement-breakpoint
SELECT set_config('app.bypass_rls', '', false);
