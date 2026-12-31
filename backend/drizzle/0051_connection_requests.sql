-- People who asked to be connected: from a friend's invite, the ISP's page, or a call. One row from the first message to the first payment.
SELECT set_config('app.bypass_rls','on',false);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "connection_requests" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
  "number" integer NOT NULL,
  "source" text NOT NULL,
  "referral_id" uuid REFERENCES "referrals"("id") ON DELETE SET NULL,
  "plan_id" uuid REFERENCES "plans"("id") ON DELETE SET NULL,
  "full_name" text NOT NULL,
  "phone" text NOT NULL,
  "alt_phone" text,
  "email" text,
  "area" text NOT NULL,
  "address" text,
  "lat" double precision,
  "lng" double precision,
  "accuracy_m" integer,
  "preferred_date" date,
  "notes" text,
  "status" text DEFAULT 'new' NOT NULL,
  "customer_id" uuid REFERENCES "customers"("id") ON DELETE SET NULL,
  "job_id" uuid REFERENCES "jobs"("id") ON DELETE SET NULL,
  "invoice_id" uuid REFERENCES "invoices"("id") ON DELETE SET NULL,
  -- The private tracking link: found by its hash, readable again only to send the same link by SMS.
  "token_hash" text NOT NULL,
  "token_enc" text NOT NULL,
  "idempotency_key" text,
  "contacted_at" timestamp with time zone,
  "contacted_by_id" uuid REFERENCES "staff_users"("id") ON DELETE SET NULL,
  "booked_at" timestamp with time zone,
  "booked_by_id" uuid REFERENCES "staff_users"("id") ON DELETE SET NULL,
  "installed_at" timestamp with time zone,
  "paid_at" timestamp with time zone,
  "connected_at" timestamp with time zone,
  "closed_at" timestamp with time zone,
  "close_reason" text,
  -- Copied from the settings at booking, so changing them later does not change what this person was told.
  "pay_when" text,
  -- The one automatic prompt after the visit: wanted, then claimed as sending, then sent, failed or skipped. Never back to wanted.
  "prompt_state" text,
  "prompt_at" timestamp with time zone,
  -- Held for a moment while any prompt is started, so two taps never make two prompts.
  "prompt_busy_until" timestamp with time zone,
  -- Paid days given back because the visit came after the payment. Set once.
  "time_back_seconds" integer,
  "link_sent_at" timestamp with time zone,
  "installed_sms_at" timestamp with time zone,
  "welcome_sent_at" timestamp with time zone,
  "login_links" integer DEFAULT 0 NOT NULL,
  "login_links_since" timestamp with time zone,
  "reminded_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "connection_requests_source_chk" CHECK ("source" IN ('referral','website','staff')),
  CONSTRAINT "connection_requests_status_chk" CHECK ("status" IN ('new','contacted','no_coverage','booked','installed','connected','cancelled')),
  CONSTRAINT "connection_requests_pay_when_chk" CHECK ("pay_when" IS NULL OR "pay_when" IN ('after_install','before_visit')),
  CONSTRAINT "connection_requests_prompt_state_chk" CHECK ("prompt_state" IS NULL OR "prompt_state" IN ('wanted','sending','sent','failed','skipped'))
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "connection_requests_number_uq" ON "connection_requests" USING btree ("tenant_id","number");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "connection_requests_token_uq" ON "connection_requests" USING btree ("token_hash");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "connection_requests_idempotency_uq" ON "connection_requests" USING btree ("tenant_id","idempotency_key") WHERE idempotency_key IS NOT NULL;--> statement-breakpoint
-- One request at a time per phone.
CREATE UNIQUE INDEX IF NOT EXISTS "connection_requests_open_phone_uq" ON "connection_requests" USING btree ("tenant_id","phone") WHERE status IN ('new','contacted','no_coverage','booked','installed');--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "connection_requests_status_idx" ON "connection_requests" USING btree ("tenant_id","status","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "connection_requests_referral_id_fk_idx" ON "connection_requests" USING btree ("referral_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "connection_requests_plan_id_fk_idx" ON "connection_requests" USING btree ("plan_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "connection_requests_customer_id_fk_idx" ON "connection_requests" USING btree ("customer_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "connection_requests_job_id_fk_idx" ON "connection_requests" USING btree ("job_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "connection_requests_invoice_id_fk_idx" ON "connection_requests" USING btree ("invoice_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "connection_requests_contacted_by_id_fk_idx" ON "connection_requests" USING btree ("contacted_by_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "connection_requests_booked_by_id_fk_idx" ON "connection_requests" USING btree ("booked_by_id");--> statement-breakpoint
ALTER TABLE "tenant_settings" ADD COLUMN IF NOT EXISTS "connection_prefs" jsonb DEFAULT '{"payWhen":"after_install","remindAfterHours":2,"websiteForm":true}'::jsonb NOT NULL;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "connection_requests" ENABLE ROW LEVEL SECURITY;
  ALTER TABLE "connection_requests" FORCE ROW LEVEL SECURITY;
  DROP POLICY IF EXISTS tenant_isolation ON "connection_requests";
  CREATE POLICY tenant_isolation ON "connection_requests"
    USING (tenant_id >= app_rls_lo() AND tenant_id <= app_rls_hi())
    WITH CHECK (tenant_id >= app_rls_lo() AND tenant_id <= app_rls_hi());
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'netport_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "connection_requests" TO netport_app;
  END IF;
END $$;--> statement-breakpoint
-- Live console: "<tenant>:requests" whenever a request is made or changes.
DROP TRIGGER IF EXISTS live_notify ON "connection_requests";--> statement-breakpoint
CREATE TRIGGER live_notify AFTER INSERT OR UPDATE ON "connection_requests" FOR EACH ROW EXECUTE FUNCTION netport_live_notify('requests');--> statement-breakpoint
SELECT set_config('app.bypass_rls','',false);
