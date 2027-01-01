-- Statement uploads: what each file was, what every line of it did, and the undo. Plus the check for M-Pesa payments that never reached NetPort.
SELECT set_config('app.bypass_rls','on',false);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "statement_imports" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
  "provider" text NOT NULL,
  -- The Paybill or Till the statement is for, when it is known.
  "collection_account_id" uuid REFERENCES "tenant_collection_accounts"("id") ON DELETE SET NULL,
  "file_name" text,
  "file_hash" text NOT NULL,
  -- One per preview: pressing Confirm twice is one import.
  "request_key" uuid,
  "status" text DEFAULT 'running' NOT NULL,
  "period_from" timestamp with time zone,
  "period_to" timestamp with time zone,
  -- Lines with money in, and lines left out (money out, fees, failed).
  "line_count" integer DEFAULT 0 NOT NULL,
  "ignored_count" integer DEFAULT 0 NOT NULL,
  "imported_by_id" uuid,
  "completed_at" timestamp with time zone,
  "undo_status" text,
  "undo_reason" text,
  "undo_requested_by_id" uuid,
  "undo_requested_at" timestamp with time zone,
  "undo_decided_by_id" uuid,
  "undo_self_approved" boolean DEFAULT false NOT NULL,
  "undone_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "statement_imports_provider_chk" CHECK ("provider" IN ('mpesa','bank')),
  CONSTRAINT "statement_imports_status_chk" CHECK ("status" IN ('running','completed','stopped')),
  CONSTRAINT "statement_imports_undo_chk" CHECK ("undo_status" IS NULL OR "undo_status" IN ('requested','running','done'))
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "statement_imports_request_uq" ON "statement_imports" USING btree ("tenant_id","request_key") WHERE request_key IS NOT NULL;--> statement-breakpoint
-- The same file is never worked on twice at the same time.
CREATE UNIQUE INDEX IF NOT EXISTS "statement_imports_running_uq" ON "statement_imports" USING btree ("tenant_id","file_hash") WHERE status = 'running';--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "statement_imports_tenant_idx" ON "statement_imports" USING btree ("tenant_id","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "statement_imports_hash_idx" ON "statement_imports" USING btree ("tenant_id","file_hash");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "statement_imports_collection_account_id_fk_idx" ON "statement_imports" USING btree ("collection_account_id");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "statement_import_lines" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
  "import_id" uuid NOT NULL REFERENCES "statement_imports"("id") ON DELETE CASCADE,
  "line" integer NOT NULL,
  "code" text,
  "amount_cents" bigint,
  "paid_at" timestamp with time zone,
  "account_ref" text,
  "outcome" text NOT NULL,
  "message" text,
  "payment_id" uuid REFERENCES "payments"("id"),
  -- This import made the payment row; and it is what put the money on the customer's account.
  "created_payment" boolean DEFAULT false NOT NULL,
  "credited_payment" boolean DEFAULT false NOT NULL,
  "undo_result" text,
  "undo_message" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "statement_import_lines_outcome_chk" CHECK ("outcome" IN ('credited','claim','recorded','held','unmatched','small','error')),
  CONSTRAINT "statement_import_lines_undo_chk" CHECK ("undo_result" IS NULL OR "undo_result" IN ('reversed','withdrawn','kept'))
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "statement_import_lines_line_uq" ON "statement_import_lines" USING btree ("import_id","line");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "statement_import_lines_code_idx" ON "statement_import_lines" USING btree ("import_id","code");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "statement_import_lines_tenant_id_fk_idx" ON "statement_import_lines" USING btree ("tenant_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "statement_import_lines_payment_id_fk_idx" ON "statement_import_lines" USING btree ("payment_id");--> statement-breakpoint
-- Asking M-Pesa for payments NetPort never heard about. Off until an ISP turns it on; no row means off.
CREATE TABLE IF NOT EXISTS "missed_payment_checks" (
  "account_id" uuid PRIMARY KEY NOT NULL REFERENCES "tenant_collection_accounts"("id") ON DELETE CASCADE,
  "tenant_id" uuid NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
  "enabled" boolean DEFAULT false NOT NULL,
  "nominated_number" text,
  "registered_at" timestamp with time zone,
  "last_checked_at" timestamp with time zone,
  -- M-Pesa was asked about everything up to this moment.
  "covered_until" timestamp with time zone,
  "last_error" text,
  "last_recovered_at" timestamp with time zone,
  "recovered_count" integer DEFAULT 0 NOT NULL,
  -- A time M-Pesa no longer answers for (older than 48 hours): it needs a statement.
  "gap_from" timestamp with time zone,
  "gap_to" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "missed_payment_checks_tenant_id_fk_idx" ON "missed_payment_checks" USING btree ("tenant_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "missed_payment_checks_due_idx" ON "missed_payment_checks" USING btree ("last_checked_at") WHERE enabled;--> statement-breakpoint
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['statement_imports','statement_import_lines','missed_payment_checks'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (tenant_id >= app_rls_lo() AND tenant_id <= app_rls_hi()) WITH CHECK (tenant_id >= app_rls_lo() AND tenant_id <= app_rls_hi())', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'netport_app') THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO netport_app', t);
    END IF;
  END LOOP;
END $$;--> statement-breakpoint
SELECT set_config('app.bypass_rls','',false);
