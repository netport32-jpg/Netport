-- Only a code from the provider identifies a payment. Codes typed by customers, staff or other
-- systems move to their own column; payments that may be repeats wait for a decision; decisions are
-- kept as facts that nobody can change.
--
-- Existing rows: only claims and manual payments that were NEVER credited are changed. Their typed
-- code moves from provider_receipt to claimed_reference, with an event. Credited payments, amounts,
-- balances and old repeats stay exactly as they are.
SELECT set_config('app.bypass_rls','on',false);--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "claimed_reference" text;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "duplicate_of_id" uuid REFERENCES "payments"("id");--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "amount_received_cents" bigint;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "held_against_id" uuid REFERENCES "payments"("id");--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "held_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "held_alerted_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "payments_claimed_idx" ON "payments" ("tenant_id","claimed_reference") WHERE "claimed_reference" IS NOT NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "payments_duplicate_of_id_fk_idx" ON "payments" ("duplicate_of_id") WHERE "duplicate_of_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "payments_held_against_id_fk_idx" ON "payments" ("held_against_id") WHERE "held_against_id" IS NOT NULL;--> statement-breakpoint
INSERT INTO "payment_events" ("tenant_id", "payment_id", "type", "from_status", "to_status", "data")
SELECT "tenant_id", "id", 'code_to_claim', "status", "status", jsonb_build_object('reference', "provider_receipt")
FROM "payments"
WHERE "method" IN ('claim','manual') AND "credited_at" IS NULL AND "status" IN ('pending_approval','failed','cancelled','expired') AND "provider_receipt" IS NOT NULL;--> statement-breakpoint
UPDATE "payments" SET "claimed_reference" = "provider_receipt", "provider_receipt" = NULL
WHERE "method" IN ('claim','manual') AND "credited_at" IS NULL AND "status" IN ('pending_approval','failed','cancelled','expired') AND "provider_receipt" IS NOT NULL;--> statement-breakpoint

ALTER TABLE "reversal_requests" ALTER COLUMN "requested_by_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "reversal_requests" ADD COLUMN IF NOT EXISTS "source" text NOT NULL DEFAULT 'staff';--> statement-breakpoint
ALTER TABLE "reversal_requests" ADD COLUMN IF NOT EXISTS "provider_reference" text;--> statement-breakpoint
ALTER TABLE "reversal_requests" ADD COLUMN IF NOT EXISTS "self_approved" boolean NOT NULL DEFAULT false;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "reversals_provider_reference_uq" ON "reversal_requests" ("payment_id","provider_reference") WHERE "provider_reference" IS NOT NULL;--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "payment_rules" (
  "tenant_id" uuid PRIMARY KEY NOT NULL REFERENCES "tenants"("id") ON DELETE cascade,
  "repeat_check" text NOT NULL DEFAULT 'off',
  "updated_at" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "payment_rules_repeat_check_ck" CHECK ("repeat_check" IN ('off','compare','on'))
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "payment_decisions" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL REFERENCES "tenants"("id") ON DELETE cascade,
  "payment_id" uuid NOT NULL REFERENCES "payments"("id"),
  "kind" text NOT NULL,
  "related_payment_id" uuid REFERENCES "payments"("id"),
  "from_customer_id" uuid,
  "to_customer_id" uuid,
  "amount" integer NOT NULL,
  "decided_by_id" uuid,
  "reason" text,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "payment_decisions_kind_ck" CHECK ("kind" IN ('held_separate','held_same','moved')),
  CONSTRAINT "payment_decisions_moved_ck" CHECK ("kind" <> 'moved' OR ("from_customer_id" IS NOT NULL AND "to_customer_id" IS NOT NULL AND "from_customer_id" <> "to_customer_id" AND "amount" > 0))
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "payment_decisions_held_uq" ON "payment_decisions" ("payment_id") WHERE "kind" IN ('held_separate','held_same');--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "payment_decisions_payment_id_fk_idx" ON "payment_decisions" ("payment_id","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "payment_decisions_related_payment_id_fk_idx" ON "payment_decisions" ("related_payment_id") WHERE "related_payment_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "payment_decisions_tenant_idx" ON "payment_decisions" ("tenant_id","created_at");--> statement-breakpoint
ALTER TABLE "customer_credits" ADD COLUMN IF NOT EXISTS "decision_id" uuid REFERENCES "payment_decisions"("id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "customer_credits_decision_uq" ON "customer_credits" ("decision_id","customer_id") WHERE "decision_id" IS NOT NULL;--> statement-breakpoint
-- Refused for everyone, whatever rights a release grants. Only removing a whole ISP takes them away:
-- that delete comes from the foreign key, which runs one level deeper and as the table's owner.
CREATE OR REPLACE FUNCTION payment_decisions_fixed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND pg_trigger_depth() > 1
     AND current_user = (SELECT pg_get_userbyid(relowner) FROM pg_class WHERE oid = TG_RELID) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'payment_decisions cannot be changed: add a new line instead';
END $$;--> statement-breakpoint
DROP TRIGGER IF EXISTS payment_decisions_no_change ON "payment_decisions";--> statement-breakpoint
CREATE TRIGGER payment_decisions_no_change BEFORE UPDATE OR DELETE ON "payment_decisions" FOR EACH ROW EXECUTE FUNCTION payment_decisions_fixed();--> statement-breakpoint
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['payment_rules','payment_decisions'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (tenant_id >= app_rls_lo() AND tenant_id <= app_rls_hi()) WITH CHECK (tenant_id >= app_rls_lo() AND tenant_id <= app_rls_hi())', t);
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'netport_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON payment_rules TO netport_app;
    GRANT SELECT, INSERT ON payment_decisions TO netport_app;
    REVOKE UPDATE, DELETE ON payment_decisions FROM netport_app;
  END IF;
END $$;
