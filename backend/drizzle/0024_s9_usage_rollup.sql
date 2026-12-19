CREATE TABLE "customer_usage_monthly" (
	"tenant_id" uuid NOT NULL,
	"customer_id" uuid NOT NULL,
	"month" date NOT NULL,
	"sessions" integer DEFAULT 0 NOT NULL,
	"seconds" bigint DEFAULT 0 NOT NULL,
	"download_bytes" bigint DEFAULT 0 NOT NULL,
	"upload_bytes" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "customer_usage_monthly_tenant_id_customer_id_month_pk" PRIMARY KEY("tenant_id","customer_id","month")
);
--> statement-breakpoint
ALTER TABLE "customer_usage_monthly" ADD CONSTRAINT "customer_usage_monthly_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_usage_monthly" ADD CONSTRAINT "customer_usage_monthly_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE customer_usage_monthly ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE customer_usage_monthly FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation ON customer_usage_monthly USING (app_rls_bypass() OR tenant_id = app_current_tenant()) WITH CHECK (app_rls_bypass() OR tenant_id = app_current_tenant());--> statement-breakpoint
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'netport_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON customer_usage_monthly TO netport_app;
  END IF;
END $$;
