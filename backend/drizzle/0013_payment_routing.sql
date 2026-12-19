ALTER TABLE "customers" ADD COLUMN "collection_account_id" uuid;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "nas_id" uuid;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "route_source" text;--> statement-breakpoint
ALTER TABLE "sites" ADD COLUMN "collection_account_id" uuid;--> statement-breakpoint
ALTER TABLE "customers" ADD CONSTRAINT "customers_collection_account_id_tenant_collection_accounts_id_fk" FOREIGN KEY ("collection_account_id") REFERENCES "public"."tenant_collection_accounts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_nas_id_nas_devices_id_fk" FOREIGN KEY ("nas_id") REFERENCES "public"."nas_devices"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sites" ADD CONSTRAINT "sites_collection_account_id_tenant_collection_accounts_id_fk" FOREIGN KEY ("collection_account_id") REFERENCES "public"."tenant_collection_accounts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "payments_nas_idx" ON "payments" USING btree ("tenant_id","nas_id","created_at") WHERE nas_id is not null;--> statement-breakpoint
CREATE INDEX "payments_success_paid_idx" ON "payments" USING btree ("tenant_id","paid_at") WHERE status = 'success';--> statement-breakpoint
-- The router a customer is served from: their active service account first, newest first.
-- Single definition used by payment routing (app) and payment attribution (trigger below).
-- SECURITY INVOKER: runs under the caller's RLS, so it can only ever see the current tenant.
CREATE OR REPLACE FUNCTION customer_service_nas(p_customer uuid) RETURNS uuid
LANGUAGE sql STABLE SECURITY INVOKER AS $$
  SELECT nas_id FROM service_accounts
  WHERE customer_id = p_customer
  ORDER BY (status = 'active') DESC, created_at DESC
  LIMIT 1
$$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION payments_attribute_nas() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER AS $$
BEGIN
  IF NEW.nas_id IS NULL AND NEW.customer_id IS NOT NULL THEN
    NEW.nas_id := customer_service_nas(NEW.customer_id);
  END IF;
  RETURN NEW;
END
$$;--> statement-breakpoint
DROP TRIGGER IF EXISTS payments_attribute_nas ON payments;--> statement-breakpoint
CREATE TRIGGER payments_attribute_nas BEFORE INSERT OR UPDATE OF customer_id ON payments
  FOR EACH ROW EXECUTE FUNCTION payments_attribute_nas();
