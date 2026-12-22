-- Team members get a short per-ISP number customers can find them by ("No. 12"), and an ISP can
-- add field staff who never sign in (installers, riggers): no email, so no account and no seat.
SELECT set_config('app.bypass_rls','on',false);--> statement-breakpoint
ALTER TABLE "staff_users" ALTER COLUMN "email" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "staff_users" ADD COLUMN IF NOT EXISTS "staff_number" integer;--> statement-breakpoint
UPDATE "staff_users" s SET "staff_number" = n.rn
FROM (SELECT id, row_number() OVER (PARTITION BY tenant_id ORDER BY is_owner DESC, created_at, id) AS rn FROM "staff_users") n
WHERE s.id = n.id AND s."staff_number" IS NULL;--> statement-breakpoint
ALTER TABLE "staff_users" ALTER COLUMN "staff_number" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "staff_users" ALTER COLUMN "staff_number" SET DEFAULT 0;--> statement-breakpoint
-- Every insert path (invite, sign-up, seed) gets the next number without knowing about it. The
-- per-ISP advisory lock makes concurrent inserts take turns; the unique index is the backstop.
CREATE OR REPLACE FUNCTION staff_users_assign_number() RETURNS trigger LANGUAGE plpgsql AS $fn$
BEGIN
  IF NEW.staff_number IS NULL OR NEW.staff_number = 0 THEN
    PERFORM pg_advisory_xact_lock(hashtext('staff-number:' || NEW.tenant_id::text));
    SELECT coalesce(max(staff_number), 0) + 1 INTO NEW.staff_number FROM staff_users WHERE tenant_id = NEW.tenant_id;
  END IF;
  RETURN NEW;
END
$fn$;--> statement-breakpoint
DROP TRIGGER IF EXISTS "staff_users_assign_number_trg" ON "staff_users";--> statement-breakpoint
CREATE TRIGGER "staff_users_assign_number_trg" BEFORE INSERT ON "staff_users" FOR EACH ROW EXECUTE FUNCTION staff_users_assign_number();--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "staff_users_number_uq" ON "staff_users" USING btree ("tenant_id","staff_number");--> statement-breakpoint
ALTER TABLE "staff_users" DROP CONSTRAINT IF EXISTS "staff_users_number_ck";--> statement-breakpoint
ALTER TABLE "staff_users" ADD CONSTRAINT "staff_users_number_ck" CHECK (staff_number > 0);--> statement-breakpoint
-- Someone without an email can never hold a password or an invitation.
ALTER TABLE "staff_users" DROP CONSTRAINT IF EXISTS "staff_users_no_email_no_login_ck";--> statement-breakpoint
ALTER TABLE "staff_users" ADD CONSTRAINT "staff_users_no_email_no_login_ck" CHECK (email is not null or (password_hash is null and is_owner = false));
