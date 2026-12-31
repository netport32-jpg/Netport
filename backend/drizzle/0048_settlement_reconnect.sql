-- Why a customer is suspended decides whether money lifts it: a debt is lifted by paying, anything else by staff.
-- Customers suspended before this have no reason recorded; they stay NULL and keep the old rule (a payment lifts it).
ALTER TABLE "customers" ADD COLUMN IF NOT EXISTS "suspension_reason" text;--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN IF NOT EXISTS "suspension_note" text;--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN IF NOT EXISTS "suspended_at" timestamp with time zone;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "customers" ADD CONSTRAINT "customers_suspension_reason_ck" CHECK ("suspension_reason" IN ('non_payment', 'abuse', 'other'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
-- The five-minute check of paid customers reads only what may be wrong, never every customer.
CREATE INDEX IF NOT EXISTS "access_commands_failed_paid_idx" ON "access_commands" ("updated_at") WHERE "status" = 'failed' AND "action" IN ('restore', 'set_profile');--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "service_accounts_suspended_idx" ON "service_accounts" ("customer_id") WHERE "status" = 'suspended';
