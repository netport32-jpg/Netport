-- How long records are kept: the owner's switches, a hold that stops erasing during a dispute, notices
-- about new policies, and three more documents an ISP can publish.
-- Only adds: the version before this one keeps working and does not know these tables and columns.
SELECT set_config('app.bypass_rls', 'on', false);--> statement-breakpoint
SET lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE "tenant_legal" ADD COLUMN IF NOT EXISTS "refunds" text;--> statement-breakpoint
ALTER TABLE "tenant_legal" ADD COLUMN IF NOT EXISTS "complaints" text;--> statement-breakpoint
ALTER TABLE "tenant_legal" ADD COLUMN IF NOT EXISTS "outage_credit" text;--> statement-breakpoint
ALTER TABLE "tenant_legal" DROP CONSTRAINT IF EXISTS "tenant_legal_more_size_ck";--> statement-breakpoint
ALTER TABLE "tenant_legal" ADD CONSTRAINT "tenant_legal_more_size_ck" CHECK (coalesce(length(refunds), 0) <= 60000 and coalesce(length(complaints), 0) <= 60000 and coalesce(length(outage_credit), 0) <= 60000);--> statement-breakpoint

-- A rule without a row here is off.
CREATE TABLE IF NOT EXISTS "record_rules" (
  "key" text PRIMARY KEY NOT NULL,
  "enabled" boolean NOT NULL DEFAULT false,
  "changed_by_name" text NOT NULL,
  "changed_at" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "record_rules_key_ck" CHECK ("key" IN ('closed_tickets','message_records','activity_log'))
);--> statement-breakpoint

-- customer_id empty = the whole ISP, set by NetPort.
CREATE TABLE IF NOT EXISTS "legal_holds" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
  "customer_id" uuid REFERENCES "customers"("id") ON DELETE CASCADE,
  "reason" text NOT NULL,
  "placed_by_name" text NOT NULL,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  "released_at" timestamp with time zone,
  "released_by_name" text,
  "release_note" text
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "legal_holds_customer_uq" ON "legal_holds" ("customer_id") WHERE "released_at" IS NULL AND "customer_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "legal_holds_isp_uq" ON "legal_holds" ("tenant_id") WHERE "released_at" IS NULL AND "customer_id" IS NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "legal_holds_tenant_idx" ON "legal_holds" ("tenant_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "legal_holds_customer_id_fk_idx" ON "legal_holds" ("customer_id");--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "policy_notices" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "document" text NOT NULL,
  "applies_on" date NOT NULL,
  "summary" text NOT NULL,
  "sent_to" integer NOT NULL DEFAULT 0,
  "sent_by_name" text NOT NULL,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "policy_notices_document_ck" CHECK ("document" IN ('terms','privacy','refunds','processing'))
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "policy_notices_once_uq" ON "policy_notices" ("document","applies_on");--> statement-breakpoint

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['record_rules','legal_holds','policy_notices'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
  END LOOP;
  DROP POLICY IF EXISTS platform_only ON "record_rules";
  CREATE POLICY platform_only ON "record_rules" USING (app_rls_bypass()) WITH CHECK (app_rls_bypass());
  DROP POLICY IF EXISTS platform_only ON "policy_notices";
  CREATE POLICY platform_only ON "policy_notices" USING (app_rls_bypass()) WITH CHECK (app_rls_bypass());
  -- An ISP sees and sets holds on its own customers. A hold on the whole ISP is NetPort's alone.
  DROP POLICY IF EXISTS tenant_isolation ON "legal_holds";
  CREATE POLICY tenant_isolation ON "legal_holds"
    USING (tenant_id >= app_rls_lo() AND tenant_id <= app_rls_hi() AND (customer_id IS NOT NULL OR app_rls_bypass()))
    WITH CHECK (tenant_id >= app_rls_lo() AND tenant_id <= app_rls_hi() AND (customer_id IS NOT NULL OR app_rls_bypass()));
  DROP TRIGGER IF EXISTS same_isp_links ON "legal_holds";
  CREATE TRIGGER same_isp_links BEFORE INSERT OR UPDATE OF tenant_id, customer_id ON "legal_holds" FOR EACH ROW EXECUTE FUNCTION same_isp_links('customer_id','customers');
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'netport_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "record_rules", "legal_holds", "policy_notices" TO netport_app;
  END IF;
END $$;--> statement-breakpoint

-- The activity log still cannot be changed or deleted by the app. This function is the only way a line leaves it:
-- older than two years (written here, so no caller can ask for less), the rule switched on, and no hold.
-- money_record_fixed is the one from 0058 with that single exception added.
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
  IF TG_TABLE_NAME = 'audit_logs' AND TG_OP = 'DELETE' AND current_user = owner_role
     AND current_setting('app.old_activity', true) = 'on' AND (line->>'created_at')::timestamptz < now() - interval '2 years' THEN
    RETURN OLD; -- only from erase_old_activity below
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
CREATE OR REPLACE FUNCTION erase_old_activity(most integer) RETURNS integer LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = public, pg_temp AS $$
DECLARE
  n integer;
  bypass text := coalesce(current_setting('app.bypass_rls', true), '');
BEGIN
  -- Set here, not in the heading: only a superuser may put our own settings there, and the live owner is none.
  PERFORM set_config('app.bypass_rls', 'on', true), set_config('app.old_activity', 'on', true);
  IF NOT EXISTS (SELECT 1 FROM record_rules WHERE key = 'activity_log' AND enabled) THEN
    PERFORM set_config('app.bypass_rls', bypass, true), set_config('app.old_activity', '', true);
    RETURN 0;
  END IF;
  DELETE FROM audit_logs WHERE id IN (
    SELECT a.id FROM audit_logs a WHERE a.created_at < now() - interval '2 years'
      AND NOT EXISTS (SELECT 1 FROM legal_holds h WHERE h.tenant_id = a.tenant_id AND h.released_at IS NULL)
    LIMIT least(greatest(most, 0), 5000));
  GET DIAGNOSTICS n = ROW_COUNT;
  PERFORM set_config('app.bypass_rls', bypass, true), set_config('app.old_activity', '', true);
  RETURN n;
END $$;--> statement-breakpoint
REVOKE ALL ON FUNCTION erase_old_activity(integer) FROM PUBLIC;--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'netport_app') THEN
    GRANT EXECUTE ON FUNCTION erase_old_activity(integer) TO netport_app;
  END IF;
END $$;--> statement-breakpoint
RESET lock_timeout;--> statement-breakpoint
SELECT set_config('app.bypass_rls', '', false);
