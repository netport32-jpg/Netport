-- Moving house: one row per move a customer asks for. Only adds one empty table.
SET lock_timeout = '5s';--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "house_moves" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
  "number" integer NOT NULL,
  "customer_id" uuid NOT NULL REFERENCES "customers"("id") ON DELETE CASCADE,
  "status" text DEFAULT 'new' NOT NULL,
  "area" text NOT NULL,
  "address" text,
  "lat" double precision,
  "lng" double precision,
  "accuracy_m" integer,
  "move_date" date NOT NULL,
  "phone" text NOT NULL,
  "notes" text,
  "old_area" text,
  "old_address" text,
  "fee_kes" integer,
  "refund_percent" integer DEFAULT 100 NOT NULL,
  "offer_note" text,
  "answered_at" timestamp with time zone,
  "answered_by_id" uuid REFERENCES "staff_users"("id") ON DELETE SET NULL,
  "accepted_at" timestamp with time zone,
  "invoice_id" uuid REFERENCES "invoices"("id") ON DELETE SET NULL,
  "job_id" uuid REFERENCES "jobs"("id") ON DELETE SET NULL,
  "booked_at" timestamp with time zone,
  "paused_at" timestamp with time zone,
  "refunded_kes" integer DEFAULT 0 NOT NULL,
  "done_at" timestamp with time zone,
  "closed_at" timestamp with time zone,
  "closed_by" text,
  "close_reason" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "house_moves_status_ck" CHECK (status IN ('new','offered','accepted','booked','done','not_covered','cancelled')),
  CONSTRAINT "house_moves_fee_ck" CHECK (fee_kes IS NULL OR fee_kes BETWEEN 0 AND 1000000),
  CONSTRAINT "house_moves_refund_ck" CHECK (refund_percent BETWEEN 0 AND 100 AND refunded_kes >= 0),
  CONSTRAINT "house_moves_pin_ck" CHECK ((lat IS NULL) = (lng IS NULL)),
  CONSTRAINT "house_moves_closed_by_ck" CHECK (closed_by IS NULL OR closed_by IN ('customer','staff','system'))
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "house_moves_number_uq" ON "house_moves" ("tenant_id","number");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "house_moves_one_open_uq" ON "house_moves" ("customer_id") WHERE status in ('new','offered','accepted','booked');--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "house_moves_status_idx" ON "house_moves" ("tenant_id","status","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "house_moves_customer_idx" ON "house_moves" ("customer_id","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "house_moves_job_id_fk_idx" ON "house_moves" ("job_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "house_moves_invoice_id_fk_idx" ON "house_moves" ("invoice_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "house_moves_answered_by_id_fk_idx" ON "house_moves" ("answered_by_id");--> statement-breakpoint
ALTER TABLE "house_moves" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "house_moves" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
DROP POLICY IF EXISTS tenant_isolation ON "house_moves";--> statement-breakpoint
CREATE POLICY tenant_isolation ON "house_moves" USING (tenant_id >= app_rls_lo() AND tenant_id <= app_rls_hi()) WITH CHECK (tenant_id >= app_rls_lo() AND tenant_id <= app_rls_hi());--> statement-breakpoint
DROP TRIGGER IF EXISTS live_notify ON "house_moves";--> statement-breakpoint
CREATE TRIGGER live_notify AFTER INSERT OR UPDATE ON "house_moves" FOR EACH ROW EXECUTE FUNCTION netport_live_notify('requests');--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'netport_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "house_moves" TO netport_app;
  END IF;
END $$;--> statement-breakpoint
RESET lock_timeout;
