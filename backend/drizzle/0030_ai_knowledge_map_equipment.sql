CREATE TABLE "assistant_knowledge_chunks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"source_id" uuid NOT NULL,
	"seq" integer NOT NULL,
	"content" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "assistant_knowledge_sources" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"title" text NOT NULL,
	"url" text,
	"status" text DEFAULT 'ready' NOT NULL,
	"error" text,
	"chars" integer DEFAULT 0 NOT NULL,
	"created_by_id" uuid,
	"refreshed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "equipment_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"model" text NOT NULL,
	"serial" text,
	"mac" text,
	"status" text DEFAULT 'in_stock' NOT NULL,
	"customer_id" uuid,
	"site_id" uuid,
	"staff_id" uuid,
	"cost_kes" integer,
	"notes" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "map_nodes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"name" text NOT NULL,
	"latitude" double precision NOT NULL,
	"longitude" double precision NOT NULL,
	"site_id" uuid,
	"ports" integer,
	"ports_used" integer,
	"notes" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "map_nodes_lat" CHECK ("map_nodes"."latitude" between -90 and 90),
	CONSTRAINT "map_nodes_lng" CHECK ("map_nodes"."longitude" between -180 and 180),
	CONSTRAINT "map_nodes_ports" CHECK ("map_nodes"."ports_used" is null or "map_nodes"."ports" is null or "map_nodes"."ports_used" <= "map_nodes"."ports")
);
--> statement-breakpoint
CREATE TABLE "map_routes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"name" text NOT NULL,
	"kind" text NOT NULL,
	"status" text DEFAULT 'live' NOT NULL,
	"path" jsonb NOT NULL,
	"length_m" integer DEFAULT 0 NOT NULL,
	"cores" integer,
	"from_node_id" uuid,
	"to_node_id" uuid,
	"notes" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "assistant_settings" ADD COLUMN "byo_provider" text DEFAULT 'anthropic' NOT NULL;--> statement-breakpoint
ALTER TABLE "assistant_knowledge_chunks" ADD CONSTRAINT "assistant_knowledge_chunks_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assistant_knowledge_chunks" ADD CONSTRAINT "assistant_knowledge_chunks_source_id_assistant_knowledge_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."assistant_knowledge_sources"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assistant_knowledge_sources" ADD CONSTRAINT "assistant_knowledge_sources_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assistant_knowledge_sources" ADD CONSTRAINT "assistant_knowledge_sources_created_by_id_staff_users_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."staff_users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "equipment_items" ADD CONSTRAINT "equipment_items_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "equipment_items" ADD CONSTRAINT "equipment_items_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "equipment_items" ADD CONSTRAINT "equipment_items_site_id_sites_id_fk" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "equipment_items" ADD CONSTRAINT "equipment_items_staff_id_staff_users_id_fk" FOREIGN KEY ("staff_id") REFERENCES "public"."staff_users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "map_nodes" ADD CONSTRAINT "map_nodes_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "map_nodes" ADD CONSTRAINT "map_nodes_site_id_sites_id_fk" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "map_routes" ADD CONSTRAINT "map_routes_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "map_routes" ADD CONSTRAINT "map_routes_from_node_id_map_nodes_id_fk" FOREIGN KEY ("from_node_id") REFERENCES "public"."map_nodes"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "map_routes" ADD CONSTRAINT "map_routes_to_node_id_map_nodes_id_fk" FOREIGN KEY ("to_node_id") REFERENCES "public"."map_nodes"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "assistant_knowledge_chunks_seq_uq" ON "assistant_knowledge_chunks" USING btree ("source_id","seq");--> statement-breakpoint
CREATE INDEX "assistant_knowledge_chunks_fts" ON "assistant_knowledge_chunks" USING gin (to_tsvector('english', "content"));--> statement-breakpoint
CREATE INDEX "assistant_knowledge_chunks_tenant_idx" ON "assistant_knowledge_chunks" USING btree ("tenant_id");--> statement-breakpoint
CREATE INDEX "assistant_knowledge_sources_tenant_idx" ON "assistant_knowledge_sources" USING btree ("tenant_id");--> statement-breakpoint
CREATE UNIQUE INDEX "equipment_serial_uq" ON "equipment_items" USING btree ("tenant_id","serial") WHERE "equipment_items"."serial" is not null;--> statement-breakpoint
CREATE INDEX "equipment_status_idx" ON "equipment_items" USING btree ("tenant_id","status");--> statement-breakpoint
CREATE INDEX "equipment_customer_idx" ON "equipment_items" USING btree ("customer_id") WHERE "equipment_items"."customer_id" is not null;--> statement-breakpoint
CREATE INDEX "map_nodes_tenant_idx" ON "map_nodes" USING btree ("tenant_id");--> statement-breakpoint
CREATE INDEX "map_routes_tenant_idx" ON "map_routes" USING btree ("tenant_id");--> statement-breakpoint
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['assistant_knowledge_sources','assistant_knowledge_chunks','map_nodes','map_routes','equipment_items'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (app_rls_bypass() OR tenant_id = app_current_tenant()) WITH CHECK (app_rls_bypass() OR tenant_id = app_current_tenant())', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'netport_app') THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO netport_app', t);
    END IF;
  END LOOP;
END $$;
