-- Review integrity: only verified ratings count, one vote per customer per staff member, on-the-spot ratings marked.
SELECT set_config('app.bypass_rls','on',false);--> statement-breakpoint
ALTER TABLE "feedback_responses" ADD COLUMN IF NOT EXISTS "verified" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "feedback_responses" ADD COLUMN IF NOT EXISTS "counted" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "feedback_responses" ADD COLUMN IF NOT EXISTS "on_spot" boolean DEFAULT false NOT NULL;--> statement-breakpoint
-- Existing data: keep only each customer's latest rating per staff member.
UPDATE feedback_responses f SET counted = false
WHERE f.staff_id IS NOT NULL AND EXISTS (
  SELECT 1 FROM feedback_responses g
  WHERE g.staff_id = f.staff_id AND g.customer_id = f.customer_id AND g.created_at > f.created_at
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "feedback_responses_staff_customer_idx" ON "feedback_responses" ("staff_id","customer_id") WHERE counted;
