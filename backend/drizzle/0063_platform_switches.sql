-- NetPort's own emergency switches. The first one stops all AI, for every ISP at once.
-- Only adds: the version before this one does not know the table.
SET lock_timeout = '5s';--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "platform_switches" (
  "key" text PRIMARY KEY NOT NULL,
  "off" boolean NOT NULL DEFAULT false,
  "reason" text NOT NULL,
  "changed_by_name" text NOT NULL,
  "changed_at" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "platform_switches_key_ck" CHECK ("key" IN ('ai'))
);--> statement-breakpoint
DO $$
BEGIN
  ALTER TABLE "platform_switches" ENABLE ROW LEVEL SECURITY;
  ALTER TABLE "platform_switches" FORCE ROW LEVEL SECURITY;
  DROP POLICY IF EXISTS platform_only ON "platform_switches";
  CREATE POLICY platform_only ON "platform_switches" USING (app_rls_bypass()) WITH CHECK (app_rls_bypass());
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'netport_app') THEN
    GRANT SELECT, INSERT, UPDATE ON "platform_switches" TO netport_app;
  END IF;
END $$;--> statement-breakpoint
RESET lock_timeout;
