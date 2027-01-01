-- Friend rewards that wait 14 days and can be taken back, one offer a day per customer, and
-- bulk messages marked as an offer or a service notice. Only adds.
SELECT set_config('app.bypass_rls','on',false);--> statement-breakpoint
-- NULL means the reward was made before this rule: it is never given, cancelled or taken back by NetPort.
ALTER TABLE "referral_rewards" ADD COLUMN IF NOT EXISTS "give_after" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "referral_rewards" ADD COLUMN IF NOT EXISTS "taken_back_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "referral_rewards" ADD COLUMN IF NOT EXISTS "taken_back_reason" text;--> statement-breakpoint
ALTER TABLE "referral_rewards" ADD COLUMN IF NOT EXISTS "taken_back_credit_id" uuid REFERENCES "customer_credits"("id") ON DELETE SET NULL;--> statement-breakpoint
-- What was already used when the reward was taken back. Shown to staff; nothing collects it.
ALTER TABLE "referral_rewards" ADD COLUMN IF NOT EXISTS "recover_cents" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "referral_rewards_taken_back_credit_id_fk_idx" ON "referral_rewards" USING btree ("taken_back_credit_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "referral_rewards_due_idx" ON "referral_rewards" USING btree ("give_after") WHERE given_at IS NULL AND taken_back_at IS NULL AND give_after IS NOT NULL;--> statement-breakpoint
-- NULL = sent by the version before this one: promotional messages were offers, all others notices.
ALTER TABLE "broadcasts" ADD COLUMN IF NOT EXISTS "kind" text;--> statement-breakpoint
-- One row per customer per day in Kenya: the unique key is what holds the limit when two sends meet.
CREATE TABLE IF NOT EXISTS "offer_sends" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
  "customer_id" uuid NOT NULL REFERENCES "customers"("id") ON DELETE CASCADE,
  "day" date NOT NULL,
  "source" text NOT NULL,
  "source_id" uuid NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "offer_sends_source_chk" CHECK ("source" IN ('campaign','broadcast'))
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "offer_sends_day_uq" ON "offer_sends" USING btree ("tenant_id","customer_id","day");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "offer_sends_customer_id_fk_idx" ON "offer_sends" USING btree ("customer_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "offer_sends_tenant_day_idx" ON "offer_sends" USING btree ("tenant_id","day");--> statement-breakpoint
-- Offers already sent today count, so nobody gets a second one on the day of the release.
INSERT INTO "offer_sends" ("tenant_id","customer_id","day","source","source_id")
SELECT e.tenant_id, e.customer_id, (now() AT TIME ZONE 'Africa/Nairobi')::date, 'campaign', e.campaign_id
FROM "campaign_events" e JOIN "customers" c ON c.id = e.customer_id
WHERE e.event = 'offer_notified' AND e.created_at >= date_trunc('day', now() AT TIME ZONE 'Africa/Nairobi') AT TIME ZONE 'Africa/Nairobi'
ON CONFLICT DO NOTHING;--> statement-breakpoint
INSERT INTO "offer_sends" ("tenant_id","customer_id","day","source","source_id")
SELECT n.tenant_id, n.customer_id, (now() AT TIME ZONE 'Africa/Nairobi')::date, 'broadcast', n.broadcast_id
FROM "notifications" n
WHERE n.type = 'promo' AND n.broadcast_id IS NOT NULL AND n.created_at >= date_trunc('day', now() AT TIME ZONE 'Africa/Nairobi') AT TIME ZONE 'Africa/Nairobi'
ON CONFLICT DO NOTHING;--> statement-breakpoint
ALTER TABLE "offer_sends" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "offer_sends" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
DROP POLICY IF EXISTS tenant_isolation ON "offer_sends";--> statement-breakpoint
CREATE POLICY tenant_isolation ON "offer_sends" USING (tenant_id >= app_rls_lo() AND tenant_id <= app_rls_hi()) WITH CHECK (tenant_id >= app_rls_lo() AND tenant_id <= app_rls_hi());--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'netport_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON offer_sends TO netport_app;
  END IF;
END $$;--> statement-breakpoint
SELECT set_config('app.bypass_rls','',false);
