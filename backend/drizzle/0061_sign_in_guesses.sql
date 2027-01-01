-- Wrong passwords counted for each address, so that a stranger's guesses slow the stranger down and not the real person.
-- Only adds: the version before this one keeps working and does not know this table.
SELECT set_config('app.bypass_rls', 'on', false);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "sign_in_guesses" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "account_hash" text NOT NULL,
  "address" text NOT NULL,
  "tries" integer NOT NULL DEFAULT 1,
  "started_at" timestamp with time zone NOT NULL DEFAULT now()
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "sign_in_guesses_uq" ON "sign_in_guesses" USING btree ("account_hash","address");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "sign_in_guesses_started_idx" ON "sign_in_guesses" USING btree ("started_at");--> statement-breakpoint
DO $$
BEGIN
  -- Before anyone is signed in there is no ISP yet: reachable by the sign-in code only.
  ALTER TABLE "sign_in_guesses" ENABLE ROW LEVEL SECURITY;
  ALTER TABLE "sign_in_guesses" FORCE ROW LEVEL SECURITY;
  DROP POLICY IF EXISTS platform_only ON "sign_in_guesses";
  CREATE POLICY platform_only ON "sign_in_guesses" USING (app_rls_bypass()) WITH CHECK (app_rls_bypass());
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'netport_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "sign_in_guesses" TO netport_app;
  END IF;
END $$;--> statement-breakpoint
SELECT set_config('app.bypass_rls', '', false);
