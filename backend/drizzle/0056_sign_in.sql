-- Automatic sign-out, private staff notes on tickets, and Continue with Google for ISP staff.
SELECT set_config('app.bypass_rls','on',false);--> statement-breakpoint
-- Everyone signed in now gets a full new allowance, counted from this moment. The server that is still running writes no value, and gets the same.
ALTER TABLE "sessions" ADD COLUMN IF NOT EXISTS "signed_in_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
-- Empty for a sign-in from before this release: its page does not report activity yet, so it is not signed out for being away.
ALTER TABLE "sessions" ADD COLUMN IF NOT EXISTS "last_activity_at" timestamp with time zone;--> statement-breakpoint
-- A table of its own, not a flag on ticket_events: whatever shows ticket_events to customers, also an older version of the server, can never show a note.
CREATE TABLE IF NOT EXISTS "ticket_notes" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
  "ticket_id" uuid NOT NULL REFERENCES "tickets"("id") ON DELETE CASCADE,
  "author_id" uuid REFERENCES "staff_users"("id") ON DELETE SET NULL,
  "body" text NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ticket_notes_ticket_idx" ON "ticket_notes" USING btree ("ticket_id","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ticket_notes_tenant_idx" ON "ticket_notes" USING btree ("tenant_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ticket_notes_author_id_fk_idx" ON "ticket_notes" USING btree ("author_id");--> statement-breakpoint
-- Accounts at another provider that may sign in as one of ours.
CREATE TABLE IF NOT EXISTS "external_identities" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
  "account_type" text NOT NULL,
  "account_id" uuid NOT NULL REFERENCES "staff_users"("id") ON DELETE CASCADE,
  "provider" text NOT NULL,
  -- The provider's own permanent id. The email can change hands; this cannot.
  "subject" text NOT NULL,
  "email" text NOT NULL,
  "email_verified" boolean NOT NULL,
  "connected_at" timestamp with time zone DEFAULT now() NOT NULL,
  "last_used_at" timestamp with time zone,
  CONSTRAINT "external_identities_account_type_chk" CHECK ("account_type" = 'staff'),
  CONSTRAINT "external_identities_provider_chk" CHECK ("provider" = 'google')
);--> statement-breakpoint
-- One Google account per person, and one person per Google account in each ISP.
CREATE UNIQUE INDEX IF NOT EXISTS "external_identities_account_uq" ON "external_identities" USING btree ("account_id","provider");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "external_identities_subject_uq" ON "external_identities" USING btree ("provider","subject","tenant_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "external_identities_tenant_id_fk_idx" ON "external_identities" USING btree ("tenant_id");--> statement-breakpoint
-- One trip to Google and back: ten minutes, each step once.
CREATE TABLE IF NOT EXISTS "google_sign_ins" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "purpose" text NOT NULL,
  "origin" text NOT NULL,
  "only_workspace_id" uuid REFERENCES "tenants"("id") ON DELETE CASCADE,
  "account_id" uuid REFERENCES "staff_users"("id") ON DELETE CASCADE,
  "invite_id" uuid REFERENCES "invites"("id") ON DELETE CASCADE,
  "page_hash" text NOT NULL,
  "ticket_hash" text NOT NULL,
  "browser_hash" text,
  "state_hash" text,
  "nonce" text,
  "pkce_enc" text,
  "code_hash" text,
  "subject" text,
  "email" text,
  "email_verified" boolean,
  "opened_at" timestamp with time zone,
  "returned_at" timestamp with time zone,
  "finished_at" timestamp with time zone,
  "expires_at" timestamp with time zone NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "google_sign_ins_purpose_chk" CHECK ("purpose" IN ('sign_in','connect','invite'))
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "google_sign_ins_ticket_uq" ON "google_sign_ins" USING btree ("ticket_hash");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "google_sign_ins_state_uq" ON "google_sign_ins" USING btree ("state_hash");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "google_sign_ins_code_uq" ON "google_sign_ins" USING btree ("code_hash");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "google_sign_ins_expires_idx" ON "google_sign_ins" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "google_sign_ins_only_workspace_id_fk_idx" ON "google_sign_ins" USING btree ("only_workspace_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "google_sign_ins_account_id_fk_idx" ON "google_sign_ins" USING btree ("account_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "google_sign_ins_invite_id_fk_idx" ON "google_sign_ins" USING btree ("invite_id");--> statement-breakpoint
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['ticket_notes','external_identities'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (tenant_id >= app_rls_lo() AND tenant_id <= app_rls_hi()) WITH CHECK (tenant_id >= app_rls_lo() AND tenant_id <= app_rls_hi())', t);
  END LOOP;
  -- Before anyone is signed in there is no ISP yet: reachable by the sign-in code only.
  ALTER TABLE "google_sign_ins" ENABLE ROW LEVEL SECURITY;
  ALTER TABLE "google_sign_ins" FORCE ROW LEVEL SECURITY;
  DROP POLICY IF EXISTS platform_only ON "google_sign_ins";
  CREATE POLICY platform_only ON "google_sign_ins" USING (app_rls_bypass()) WITH CHECK (app_rls_bypass());
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'netport_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "ticket_notes", "external_identities", "google_sign_ins" TO netport_app;
  END IF;
END $$;--> statement-breakpoint
DROP TRIGGER IF EXISTS live_notify ON "ticket_notes";--> statement-breakpoint
CREATE TRIGGER live_notify AFTER INSERT ON "ticket_notes" FOR EACH ROW EXECUTE FUNCTION netport_live_notify('tickets');--> statement-breakpoint
SELECT set_config('app.bypass_rls','',false);
