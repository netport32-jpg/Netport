-- Referral wait set by the ISP, tickets waiting for staff (menu badges), location requests to
-- customers, and the "See home locations" permission.
SELECT set_config('app.bypass_rls','on',false);--> statement-breakpoint
ALTER TABLE "referral_programs" ADD COLUMN IF NOT EXISTS "referrer_min_days" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "tickets" ADD COLUMN IF NOT EXISTS "needs_staff_at" timestamp with time zone;--> statement-breakpoint
UPDATE "tickets" SET "needs_staff_at" = "created_at" WHERE "status" = 'open' AND "assigned_to_id" IS NULL AND "needs_staff_at" IS NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "tickets_needs_staff_idx" ON "tickets" ("tenant_id") WHERE "needs_staff_at" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN IF NOT EXISTS "location_requested_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN IF NOT EXISTS "location_requested_by_id" uuid;--> statement-breakpoint
INSERT INTO permissions (code, module, label, description) VALUES
  ('customers.location', 'customers', 'See home locations', 'See where customers live on the map and on their page, with directions. Staff without it still see a customer''s home while they are assigned a job or ticket for that customer.')
ON CONFLICT (code) DO UPDATE SET module = EXCLUDED.module, label = EXCLUDED.label, description = EXCLUDED.description;--> statement-breakpoint
-- Keep today's access: owners, front desk and technicians, plus any role that could already place homes.
INSERT INTO staff_role_permissions (tenant_id, role_id, permission_code)
SELECT r.tenant_id, r.id, 'customers.location' FROM staff_roles r
WHERE (r.is_preset AND r.slug IN ('super_admin', 'customer_service', 'tech_support'))
   OR EXISTS (SELECT 1 FROM staff_role_permissions p WHERE p.role_id = r.id AND p.permission_code IN ('customers.edit', 'network.manage'))
ON CONFLICT DO NOTHING;
--> statement-breakpoint
-- Live console: any change to these tables sends "<tenant>:<topic>" on channel netport_live, at commit.
-- Identical signals in one transaction are sent once by Postgres, so bulk updates stay cheap.
CREATE OR REPLACE FUNCTION netport_live_notify() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.tenant_id IS NOT NULL THEN
    PERFORM pg_notify('netport_live', NEW.tenant_id::text || ':' || TG_ARGV[0]);
  END IF;
  RETURN NULL;
END $$;--> statement-breakpoint
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES ('tickets','tickets'), ('assistant_conversations','inbox'), ('payments','payments'), ('approval_requests','approvals'), ('incidents','incidents'), ('jobs','jobs')) AS v(tbl, topic) LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS live_notify ON %I', r.tbl);
    EXECUTE format('CREATE TRIGGER live_notify AFTER INSERT OR UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION netport_live_notify(%L)', r.tbl, r.topic);
  END LOOP;
END $$;--> statement-breakpoint
DROP TRIGGER IF EXISTS live_notify_location ON "customers";--> statement-breakpoint
CREATE TRIGGER live_notify_location AFTER UPDATE OF latitude, longitude, location_requested_at ON "customers" FOR EACH ROW EXECUTE FUNCTION netport_live_notify('customers');
