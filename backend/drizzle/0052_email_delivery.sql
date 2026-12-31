-- Email addresses that do not work, and how many emails went out each day.
SELECT set_config('app.bypass_rls','on',false);--> statement-breakpoint
-- One list per ISP, so an ISP never learns whom another one writes to. No tenant = NetPort's own mail, or a report that names no ISP.
CREATE TABLE IF NOT EXISTS "email_suppressions" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid REFERENCES "tenants"("id") ON DELETE CASCADE,
  -- Keyed hash of the address in small letters: enough to look one up, and no copy of it stays after a customer is erased.
  "address_hash" text NOT NULL,
  "reason" text NOT NULL,
  "event_at" timestamp with time zone NOT NULL,
  -- Allowed again by the platform owner. The row stays, so an old report sent once more does not block it again.
  "cleared_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "email_suppressions_reason_chk" CHECK ("reason" IN ('bounced','complained','refused'))
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "email_suppressions_address_uq" ON "email_suppressions" USING btree ("address_hash", (coalesce("tenant_id", '00000000-0000-0000-0000-000000000000'::uuid)));--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "email_suppressions_tenant_id_fk_idx" ON "email_suppressions" USING btree ("tenant_id");--> statement-breakpoint
-- One row per UTC day for the whole platform (the provider's day), kept only while a limit is set.
CREATE TABLE IF NOT EXISTS "email_daily_counts" (
  "day" date PRIMARY KEY NOT NULL,
  "sent" integer DEFAULT 0 NOT NULL,
  "day_warned_at" timestamp with time zone,
  "month_warned_at" timestamp with time zone
);--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "email_suppressions" ENABLE ROW LEVEL SECURITY;
  ALTER TABLE "email_suppressions" FORCE ROW LEVEL SECURITY;
  DROP POLICY IF EXISTS tenant_isolation ON "email_suppressions";
  -- "tenant_id" may be empty here, and a range would hide those rows from system work too.
  CREATE POLICY tenant_isolation ON "email_suppressions"
    USING (app_rls_bypass() OR tenant_id = app_current_tenant())
    WITH CHECK (app_rls_bypass() OR tenant_id = app_current_tenant());
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'netport_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "email_suppressions", "email_daily_counts" TO netport_app;
  END IF;
END $$;--> statement-breakpoint
SELECT set_config('app.bypass_rls','',false);
