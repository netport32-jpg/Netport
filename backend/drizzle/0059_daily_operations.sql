-- Daily operations: missed visits and customers asking for another time on jobs, and ISP equipment
-- still at the homes of customers who left. Only adds: the version before this one keeps working.
SELECT set_config('app.bypass_rls', 'on', false);--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN IF NOT EXISTS "missed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN IF NOT EXISTS "missed_reason" text;--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN IF NOT EXISTS "missed_count" integer NOT NULL DEFAULT 0;--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN IF NOT EXISTS "asked_start" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN IF NOT EXISTS "asked_end" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN IF NOT EXISTS "asked_note" text;--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN IF NOT EXISTS "asked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN IF NOT EXISTS "asked_status" text;--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN IF NOT EXISTS "asked_reply" text;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "jobs_asked_idx" ON "jobs" ("tenant_id") WHERE "asked_status" = 'waiting';--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "jobs_start_idx" ON "jobs" ("tenant_id","scheduled_start") WHERE "scheduled_start" IS NOT NULL;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "equipment_collections" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenant_id" uuid NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
  "equipment_id" uuid REFERENCES "equipment_items"("id") ON DELETE SET NULL,
  "customer_id" uuid REFERENCES "customers"("id") ON DELETE SET NULL,
  "status" text NOT NULL DEFAULT 'waiting',
  "left_reason" text NOT NULL,
  "left_at" timestamp with time zone NOT NULL,
  "kind" text NOT NULL,
  "model" text NOT NULL,
  "serial" text,
  "job_id" uuid REFERENCES "jobs"("id") ON DELETE SET NULL,
  "resolved_at" timestamp with time zone,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "equipment_collections_status_ck" CHECK ("status" IN ('waiting','collected','lost','written_off','came_back','moved')),
  CONSTRAINT "equipment_collections_reason_ck" CHECK ("left_reason" IN ('deleted','cancelled','lapsed'))
);--> statement-breakpoint
-- One open line per item, however often or from how many places the list is worked out.
CREATE UNIQUE INDEX IF NOT EXISTS "equipment_collections_open_uq" ON "equipment_collections" ("equipment_id") WHERE "status" = 'waiting';--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "equipment_collections_equipment_id_fk_idx" ON "equipment_collections" ("equipment_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "equipment_collections_customer_id_fk_idx" ON "equipment_collections" ("customer_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "equipment_collections_job_id_fk_idx" ON "equipment_collections" ("job_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "equipment_collections_tenant_idx" ON "equipment_collections" ("tenant_id","status","left_at");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "equipment_collection_events" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenant_id" uuid NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
  "collection_id" uuid NOT NULL REFERENCES "equipment_collections"("id") ON DELETE CASCADE,
  "type" text NOT NULL,
  "actor_id" uuid,
  "note" text,
  "data" jsonb,
  "created_at" timestamp with time zone NOT NULL DEFAULT now()
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "equipment_collection_events_line_idx" ON "equipment_collection_events" ("collection_id","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "equipment_collection_events_tenant_idx" ON "equipment_collection_events" ("tenant_id");--> statement-breakpoint
-- The history is only ever added to. Removing a whole ISP still takes it away (that delete comes
-- from the foreign key, one level deeper).
CREATE OR REPLACE FUNCTION equipment_collection_events_fixed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND pg_trigger_depth() > 1
     AND current_user = (SELECT pg_get_userbyid(relowner) FROM pg_class WHERE oid = TG_RELID) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'equipment_collection_events cannot be changed: add a new line instead';
END $$;--> statement-breakpoint
DROP TRIGGER IF EXISTS equipment_collection_events_no_change ON "equipment_collection_events";--> statement-breakpoint
CREATE TRIGGER equipment_collection_events_no_change BEFORE UPDATE OR DELETE ON "equipment_collection_events" FOR EACH ROW EXECUTE FUNCTION equipment_collection_events_fixed();--> statement-breakpoint
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['equipment_collections','equipment_collection_events'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (tenant_id >= app_rls_lo() AND tenant_id <= app_rls_hi()) WITH CHECK (tenant_id >= app_rls_lo() AND tenant_id <= app_rls_hi())', t);
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'netport_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON equipment_collections TO netport_app;
    GRANT SELECT, INSERT ON equipment_collection_events TO netport_app;
    REVOKE UPDATE, DELETE ON equipment_collection_events FROM netport_app;
  END IF;
END $$;--> statement-breakpoint
SELECT set_config('app.bypass_rls', '', false);
