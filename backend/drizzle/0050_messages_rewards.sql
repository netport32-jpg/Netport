-- Messages people agreed to, referral rewards that are really given, and an editable list of safe RouterOS versions.
SELECT set_config('app.bypass_rls','on',false);--> statement-breakpoint
-- A notice sent only by SMS or WhatsApp leaves a row the customer does not see, so it is never sent twice.
ALTER TABLE "notifications" ADD COLUMN IF NOT EXISTS "in_app" boolean DEFAULT true NOT NULL;--> statement-breakpoint
-- ISPs with the in-app inbox off left no such row: mark the reminders they have already sent, so the first run after this repeats none.
INSERT INTO "notifications" ("tenant_id","customer_id","type","title","body","dedupe_key","in_app","read_at","pushed_at")
SELECT s."tenant_id", s."customer_id", 'expiry', 'Renewal reminder', 'Sent before this record was kept.',
  'expiry:' || s."id" || ':' || to_char(s."expires_at" AT TIME ZONE 'Africa/Nairobi', 'YYYY-MM-DD') || ':' || CASE WHEN s."expires_at" <= now() + interval '1 day' THEN '1d' ELSE '3d' END,
  false, now(), now()
FROM "subscriptions" s JOIN "tenant_settings" ts ON ts."tenant_id" = s."tenant_id"
WHERE s."status" = 'active' AND s."expires_at" > now() AND s."expires_at" < now() + interval '3 days'
  AND ts."notification_prefs"->>'enableInApp' = 'false'
  AND EXISTS (SELECT 1 FROM "invoices" i WHERE i."customer_id" = s."customer_id" AND i."status" = 'open')
ON CONFLICT DO NOTHING;--> statement-breakpoint
-- When a reward was really given; empty means it was promised and not given yet. Nothing is paid here.
ALTER TABLE "referral_rewards" ADD COLUMN IF NOT EXISTS "given_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "referral_rewards" ADD COLUMN IF NOT EXISTS "credit_id" uuid REFERENCES "customer_credits"("id") ON DELETE SET NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "referral_rewards_credit_id_fk_idx" ON "referral_rewards" USING btree ("credit_id");--> statement-breakpoint
-- Credit was always given: link those rewards to their line in the customer's ledger.
UPDATE "referral_rewards" w SET "given_at" = c."created_at", "credit_id" = c."id"
FROM "referrals" r, "customer_credits" c
WHERE w."given_at" IS NULL AND w."reward_type" = 'credit' AND r."id" = w."referral_id"
  AND c."tenant_id" = w."tenant_id" AND c."customer_id" = w."customer_id" AND c."kind" = 'referral_reward' AND c."note" = 'Referral reward (' || r."code" || ')';--> statement-breakpoint
-- One row, for the whole platform: the oldest RouterOS versions without known holes. No row = the list in the code.
CREATE TABLE IF NOT EXISTS "routeros_safe_versions" (
  "id" integer PRIMARY KEY DEFAULT 1 CONSTRAINT "routeros_safe_versions_one_row" CHECK ("id" = 1),
  "versions" jsonb NOT NULL,
  "note" text,
  "updated_by" text,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'netport_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "routeros_safe_versions" TO netport_app;
  END IF;
END $$;--> statement-breakpoint
SELECT set_config('app.bypass_rls','',false);
