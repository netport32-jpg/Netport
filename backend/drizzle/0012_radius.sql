CREATE TABLE "radius_sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"nas_id" uuid NOT NULL,
	"service_account_id" uuid,
	"customer_id" uuid,
	"acct_session_id" text NOT NULL,
	"username" text NOT NULL,
	"framed_ip" text,
	"calling_station_id" text,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"stopped_at" timestamp with time zone,
	"session_seconds" integer DEFAULT 0 NOT NULL,
	"input_bytes" bigint DEFAULT 0 NOT NULL,
	"output_bytes" bigint DEFAULT 0 NOT NULL,
	"terminate_cause" text
);
--> statement-breakpoint
ALTER TABLE "plans" ADD COLUMN "device_limit" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "service_accounts" ADD COLUMN "password_enc" text;--> statement-breakpoint
ALTER TABLE "radius_sessions" ADD CONSTRAINT "radius_sessions_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "radius_sessions" ADD CONSTRAINT "radius_sessions_nas_id_nas_devices_id_fk" FOREIGN KEY ("nas_id") REFERENCES "public"."nas_devices"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "radius_sessions" ADD CONSTRAINT "radius_sessions_service_account_id_service_accounts_id_fk" FOREIGN KEY ("service_account_id") REFERENCES "public"."service_accounts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "radius_sessions" ADD CONSTRAINT "radius_sessions_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "radius_sessions_nas_session_uq" ON "radius_sessions" USING btree ("tenant_id","nas_id","acct_session_id");--> statement-breakpoint
CREATE INDEX "radius_sessions_open_idx" ON "radius_sessions" USING btree ("tenant_id","service_account_id") WHERE "radius_sessions"."stopped_at" is null;--> statement-breakpoint
CREATE INDEX "radius_sessions_customer_time_idx" ON "radius_sessions" USING btree ("tenant_id","customer_id","started_at");--> statement-breakpoint
CREATE INDEX "service_accounts_tenant_user_idx" ON "service_accounts" USING btree ("tenant_id","username");--> statement-breakpoint
ALTER TABLE "radius_sessions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "radius_sessions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
DROP POLICY IF EXISTS tenant_isolation ON "radius_sessions";--> statement-breakpoint
CREATE POLICY tenant_isolation ON "radius_sessions"
  USING (app_rls_bypass() OR tenant_id = app_current_tenant())
  WITH CHECK (app_rls_bypass() OR tenant_id = app_current_tenant());--> statement-breakpoint
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'netport_app') THEN
    EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON radius_sessions TO netport_app';
  END IF;
END $$;
