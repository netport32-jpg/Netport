-- Deleted ISPs are erased 30 days later; NetPort's own invoices stay, on a row that only has the company name.
ALTER TABLE "tenants" ADD COLUMN IF NOT EXISTS "erased_at" timestamp with time zone;--> statement-breakpoint
-- ISPs deleted before this existed were only hidden. They get the full 30 days from now, so any can still be restored.
UPDATE "tenants" SET "scheduled_purge_at" = now() + interval '30 days' WHERE "deleted_at" IS NOT NULL;
