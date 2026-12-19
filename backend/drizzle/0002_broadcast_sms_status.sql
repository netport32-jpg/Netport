ALTER TABLE "broadcasts" ADD COLUMN "sms_status" text DEFAULT 'not_requested' NOT NULL;--> statement-breakpoint
ALTER TABLE "broadcasts" ADD COLUMN "sms_error" text;