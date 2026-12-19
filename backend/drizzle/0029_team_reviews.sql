ALTER TABLE "staff_users" ADD COLUMN "review_code" text DEFAULT upper(substr(md5(gen_random_uuid()::text), 1, 6)) NOT NULL;--> statement-breakpoint
ALTER TABLE "feedback_responses" ADD COLUMN "staff_id" uuid;--> statement-breakpoint
ALTER TABLE "feedback_responses" ADD CONSTRAINT "feedback_responses_staff_id_staff_users_id_fk" FOREIGN KEY ("staff_id") REFERENCES "public"."staff_users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "staff_users_review_code_uq" ON "staff_users" USING btree ("tenant_id","review_code");--> statement-breakpoint
CREATE UNIQUE INDEX "feedback_requests_job_uq" ON "feedback_requests" USING btree ("tenant_id","subject_type","subject_id") WHERE trigger = 'job_completed';--> statement-breakpoint
CREATE INDEX "feedback_responses_staff_idx" ON "feedback_responses" USING btree ("tenant_id","staff_id","created_at");--> statement-breakpoint
-- Existing ticket ratings belong to whoever the ticket was assigned to.
UPDATE "feedback_responses" r SET "staff_id" = t."assigned_to_id"
  FROM "tickets" t
  WHERE r."subject_type" = 'ticket' AND r."subject_id" = t."id"::text AND r."tenant_id" = t."tenant_id" AND r."staff_id" IS NULL;
