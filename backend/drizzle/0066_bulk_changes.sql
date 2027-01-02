-- Changing many customers at once: one row per change, one per customer in it. Only adds empty tables.
SET lock_timeout = '5s';--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "bulk_changes" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
  "number" integer NOT NULL,
  "action" text NOT NULL,
  "params" jsonb NOT NULL,
  "who" jsonb NOT NULL,
  "request_key" text NOT NULL,
  "reason" text NOT NULL,
  "status" text NOT NULL,
  "change_count" integer DEFAULT 0 NOT NULL,
  "money_kes" integer DEFAULT 0 NOT NULL,
  "created_by_id" uuid REFERENCES "staff_users"("id") ON DELETE SET NULL,
  "created_by_name" text NOT NULL,
  "decided_by_id" uuid REFERENCES "staff_users"("id") ON DELETE SET NULL,
  "decided_by_name" text,
  "decided_at" timestamp with time zone,
  "decision_note" text,
  "expires_at" timestamp with time zone NOT NULL,
  "progress_at" timestamp with time zone DEFAULT now() NOT NULL,
  "finished_at" timestamp with time zone,
  "undo_by_id" uuid REFERENCES "staff_users"("id") ON DELETE SET NULL,
  "undo_by_name" text,
  "undone_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "bulk_changes_action_ck" CHECK (action IN ('plan','area','expiry','suspend','reactivate','message')),
  CONSTRAINT "bulk_changes_status_ck" CHECK (status IN ('requested','approved','applying','done','rejected','cancelled','undoing','undone'))
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "bulk_changes_number_uq" ON "bulk_changes" ("tenant_id","number");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "bulk_changes_request_key_uq" ON "bulk_changes" ("tenant_id","request_key");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "bulk_changes_created_idx" ON "bulk_changes" ("tenant_id","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "bulk_changes_working_idx" ON "bulk_changes" ("progress_at") WHERE status in ('approved','applying','undoing');--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "bulk_changes_created_by_id_fk_idx" ON "bulk_changes" ("created_by_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "bulk_changes_decided_by_id_fk_idx" ON "bulk_changes" ("decided_by_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "bulk_changes_undo_by_id_fk_idx" ON "bulk_changes" ("undo_by_id");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "bulk_change_items" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
  "bulk_id" uuid NOT NULL REFERENCES "bulk_changes"("id") ON DELETE CASCADE,
  "customer_id" uuid NOT NULL REFERENCES "customers"("id") ON DELETE CASCADE,
  "before" jsonb NOT NULL,
  "after" jsonb,
  "money_kes" integer DEFAULT 0 NOT NULL,
  "status" text NOT NULL,
  "note" text,
  "done_at" timestamp with time zone,
  CONSTRAINT "bulk_change_items_status_ck" CHECK (status IN ('pending','done','skipped','failed','undone','kept'))
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "bulk_change_items_customer_uq" ON "bulk_change_items" ("bulk_id","customer_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "bulk_change_items_customer_id_fk_idx" ON "bulk_change_items" ("customer_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "bulk_change_items_tenant_idx" ON "bulk_change_items" ("tenant_id","bulk_id");--> statement-breakpoint
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['bulk_changes','bulk_change_items'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (tenant_id >= app_rls_lo() AND tenant_id <= app_rls_hi()) WITH CHECK (tenant_id >= app_rls_lo() AND tenant_id <= app_rls_hi())', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'netport_app') THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO netport_app', t);
    END IF;
  END LOOP;
END $$;--> statement-breakpoint
RESET lock_timeout;
