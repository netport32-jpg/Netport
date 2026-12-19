CREATE INDEX "audit_logs_target_idx" ON "audit_logs" USING btree ("tenant_id","target_type","target_id","created_at");--> statement-breakpoint
CREATE INDEX "payments_receipt_search_idx" ON "payments" USING btree ("tenant_id","provider_receipt") WHERE provider_receipt is not null;--> statement-breakpoint
CREATE INDEX "radius_sessions_updated_idx" ON "radius_sessions" USING btree ("tenant_id","updated_at");--> statement-breakpoint
CREATE INDEX "radius_sessions_mac_idx" ON "radius_sessions" USING btree ("tenant_id","calling_station_id") WHERE calling_station_id is not null;--> statement-breakpoint
CREATE INDEX "radius_sessions_ip_idx" ON "radius_sessions" USING btree ("tenant_id","framed_ip") WHERE framed_ip is not null;