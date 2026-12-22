DROP INDEX "customer_credits_customer_idx";--> statement-breakpoint
DROP INDEX "invoices_customer_status_idx";--> statement-breakpoint
DROP INDEX "payments_customer_idx";--> statement-breakpoint
DROP INDEX "notifications_customer_idx";--> statement-breakpoint
DROP INDEX "radius_sessions_customer_time_idx";--> statement-breakpoint
DROP INDEX "service_accounts_customer_idx";--> statement-breakpoint
ALTER TABLE "mpesa_callbacks" ADD COLUMN "account_id" uuid;--> statement-breakpoint
ALTER TABLE "mpesa_callbacks" ADD COLUMN "attempts" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
CREATE INDEX "customer_credits_invoice_id_fk_idx" ON "customer_credits" USING btree ("invoice_id");--> statement-breakpoint
CREATE INDEX "customer_credits_payment_id_fk_idx" ON "customer_credits" USING btree ("payment_id");--> statement-breakpoint
CREATE INDEX "invoices_subscription_id_fk_idx" ON "invoices" USING btree ("subscription_id");--> statement-breakpoint
CREATE INDEX "mpesa_callbacks_retry_idx" ON "mpesa_callbacks" USING btree ("created_at") WHERE result in ('received', 'error');--> statement-breakpoint
CREATE INDEX "payments_nas_id_fk_idx" ON "payments" USING btree ("nas_id");--> statement-breakpoint
CREATE INDEX "payments_invoice_id_fk_idx" ON "payments" USING btree ("invoice_id");--> statement-breakpoint
CREATE INDEX "plan_allowlist_customer_id_fk_idx" ON "plan_allowlist" USING btree ("customer_id");--> statement-breakpoint
CREATE INDEX "reversal_requests_payment_id_fk_idx" ON "reversal_requests" USING btree ("payment_id");--> statement-breakpoint
CREATE INDEX "subscription_changes_invoice_id_fk_idx" ON "subscription_changes" USING btree ("invoice_id");--> statement-breakpoint
CREATE INDEX "subscription_changes_customer_id_fk_idx" ON "subscription_changes" USING btree ("customer_id");--> statement-breakpoint
CREATE INDEX "subscription_changes_subscription_id_fk_idx" ON "subscription_changes" USING btree ("subscription_id");--> statement-breakpoint
CREATE INDEX "subscriptions_customer_id_fk_idx" ON "subscriptions" USING btree ("customer_id");--> statement-breakpoint
CREATE INDEX "tickets_incident_id_fk_idx" ON "tickets" USING btree ("incident_id");--> statement-breakpoint
CREATE INDEX "tickets_customer_id_fk_idx" ON "tickets" USING btree ("customer_id");--> statement-breakpoint
CREATE INDEX "access_commands_customer_id_fk_idx" ON "access_commands" USING btree ("customer_id");--> statement-breakpoint
CREATE INDEX "customer_usage_monthly_customer_id_fk_idx" ON "customer_usage_monthly" USING btree ("customer_id");--> statement-breakpoint
CREATE INDEX "radius_sessions_service_account_id_fk_idx" ON "radius_sessions" USING btree ("service_account_id");--> statement-breakpoint
CREATE INDEX "radius_sessions_nas_id_fk_idx" ON "radius_sessions" USING btree ("nas_id");--> statement-breakpoint
CREATE INDEX "router_cpes_customer_id_fk_idx" ON "router_cpes" USING btree ("customer_id");--> statement-breakpoint
CREATE INDEX "router_discoveries_nas_id_fk_idx" ON "router_discoveries" USING btree ("nas_id");--> statement-breakpoint
CREATE INDEX "router_heartbeats_nas_id_fk_idx" ON "router_heartbeats" USING btree ("nas_id");--> statement-breakpoint
CREATE INDEX "router_onboarding_tokens_nas_id_fk_idx" ON "router_onboarding_tokens" USING btree ("nas_id");--> statement-breakpoint
CREATE INDEX "service_accounts_nas_id_fk_idx" ON "service_accounts" USING btree ("nas_id");--> statement-breakpoint
CREATE INDEX "campaign_events_campaign_id_fk_idx" ON "campaign_events" USING btree ("campaign_id");--> statement-breakpoint
CREATE INDEX "feedback_requests_customer_id_fk_idx" ON "feedback_requests" USING btree ("customer_id");--> statement-breakpoint
CREATE INDEX "feedback_responses_customer_id_fk_idx" ON "feedback_responses" USING btree ("customer_id");--> statement-breakpoint
CREATE INDEX "referral_rewards_customer_id_fk_idx" ON "referral_rewards" USING btree ("customer_id");--> statement-breakpoint
CREATE INDEX "referrals_referee_customer_id_fk_idx" ON "referrals" USING btree ("referee_customer_id");--> statement-breakpoint
CREATE INDEX "referrals_referrer_customer_id_fk_idx" ON "referrals" USING btree ("referrer_customer_id");--> statement-breakpoint
CREATE INDEX "voucher_redemptions_payment_id_fk_idx" ON "voucher_redemptions" USING btree ("payment_id");--> statement-breakpoint
CREATE INDEX "voucher_redemptions_invoice_id_fk_idx" ON "voucher_redemptions" USING btree ("invoice_id");--> statement-breakpoint
CREATE INDEX "voucher_redemptions_customer_id_fk_idx" ON "voucher_redemptions" USING btree ("customer_id");--> statement-breakpoint
CREATE INDEX "voucher_redemptions_voucher_id_fk_idx" ON "voucher_redemptions" USING btree ("voucher_id");--> statement-breakpoint
CREATE INDEX "marketing_consent_events_customer_id_fk_idx" ON "marketing_consent_events" USING btree ("customer_id");--> statement-breakpoint
CREATE INDEX "sms_inbound_messages_customer_id_fk_idx" ON "sms_inbound_messages" USING btree ("customer_id");--> statement-breakpoint
CREATE INDEX "incident_affected_nas_id_fk_idx" ON "incident_affected" USING btree ("nas_id");--> statement-breakpoint
CREATE INDEX "incident_affected_service_account_id_fk_idx" ON "incident_affected" USING btree ("service_account_id");--> statement-breakpoint
CREATE INDEX "incident_affected_customer_id_fk_idx" ON "incident_affected" USING btree ("customer_id");--> statement-breakpoint
CREATE INDEX "portal_sessions_payment_id_fk_idx" ON "portal_sessions" USING btree ("payment_id");--> statement-breakpoint
CREATE INDEX "portal_sessions_customer_id_fk_idx" ON "portal_sessions" USING btree ("customer_id");--> statement-breakpoint
CREATE INDEX "portal_sessions_nas_id_fk_idx" ON "portal_sessions" USING btree ("nas_id");--> statement-breakpoint
CREATE INDEX "subscriber_devices_last_nas_id_fk_idx" ON "subscriber_devices" USING btree ("last_nas_id");--> statement-breakpoint
CREATE INDEX "subscriber_devices_service_account_id_fk_idx" ON "subscriber_devices" USING btree ("service_account_id");--> statement-breakpoint
CREATE INDEX "subscriber_devices_customer_id_fk_idx" ON "subscriber_devices" USING btree ("customer_id");--> statement-breakpoint
CREATE INDEX "access_voucher_batches_reseller_id_fk_idx" ON "access_voucher_batches" USING btree ("reseller_id");--> statement-breakpoint
CREATE INDEX "access_vouchers_redeemed_nas_id_fk_idx" ON "access_vouchers" USING btree ("redeemed_nas_id");--> statement-breakpoint
CREATE INDEX "access_vouchers_reseller_id_fk_idx" ON "access_vouchers" USING btree ("reseller_id");--> statement-breakpoint
CREATE INDEX "reseller_wallet_ledger_payment_id_fk_idx" ON "reseller_wallet_ledger" USING btree ("payment_id");--> statement-breakpoint
CREATE INDEX "reseller_wallet_ledger_reseller_id_fk_idx" ON "reseller_wallet_ledger" USING btree ("reseller_id");--> statement-breakpoint
CREATE INDEX "legacy_payments_import_run_id_fk_idx" ON "legacy_payments" USING btree ("import_run_id");--> statement-breakpoint
CREATE INDEX "legacy_payments_customer_id_fk_idx" ON "legacy_payments" USING btree ("customer_id");--> statement-breakpoint
CREATE INDEX "approval_requests_customer_id_fk_idx" ON "approval_requests" USING btree ("customer_id");--> statement-breakpoint
CREATE INDEX "service_extensions_subscription_id_fk_idx" ON "service_extensions" USING btree ("subscription_id");--> statement-breakpoint
CREATE INDEX "service_extensions_customer_id_fk_idx" ON "service_extensions" USING btree ("customer_id");--> statement-breakpoint
CREATE INDEX "compensation_grants_subscription_id_fk_idx" ON "compensation_grants" USING btree ("subscription_id");--> statement-breakpoint
CREATE INDEX "compensation_grants_customer_id_fk_idx" ON "compensation_grants" USING btree ("customer_id");--> statement-breakpoint
CREATE INDEX "compensation_grants_incident_id_fk_idx" ON "compensation_grants" USING btree ("incident_id");--> statement-breakpoint
CREATE INDEX "compensation_runs_incident_id_fk_idx" ON "compensation_runs" USING btree ("incident_id");--> statement-breakpoint
CREATE INDEX "jobs_ticket_id_fk_idx" ON "jobs" USING btree ("ticket_id");--> statement-breakpoint
CREATE INDEX "jobs_incident_id_fk_idx" ON "jobs" USING btree ("incident_id");--> statement-breakpoint
CREATE INDEX "jobs_nas_id_fk_idx" ON "jobs" USING btree ("nas_id");--> statement-breakpoint
CREATE INDEX "jobs_customer_id_fk_idx" ON "jobs" USING btree ("customer_id");--> statement-breakpoint
CREATE INDEX "router_update_items_nas_id_fk_idx" ON "router_update_items" USING btree ("nas_id");--> statement-breakpoint
CREATE INDEX "assistant_conversations_customer_id_fk_idx" ON "assistant_conversations" USING btree ("customer_id");--> statement-breakpoint
CREATE INDEX "equipment_items_customer_id_fk_idx" ON "equipment_items" USING btree ("customer_id");--> statement-breakpoint
CREATE INDEX "customer_credits_customer_idx" ON "customer_credits" USING btree ("customer_id");--> statement-breakpoint
CREATE INDEX "invoices_customer_status_idx" ON "invoices" USING btree ("customer_id","status");--> statement-breakpoint
CREATE INDEX "payments_customer_idx" ON "payments" USING btree ("customer_id","created_at");--> statement-breakpoint
CREATE INDEX "notifications_customer_idx" ON "notifications" USING btree ("customer_id","created_at");--> statement-breakpoint
CREATE INDEX "radius_sessions_customer_time_idx" ON "radius_sessions" USING btree ("customer_id","started_at");--> statement-breakpoint
CREATE INDEX "service_accounts_customer_idx" ON "service_accounts" USING btree ("customer_id");--> statement-breakpoint
-- Tenant isolation that can use an index. "bypass OR tenant_id = current" forces Postgres to read
-- every ISP's rows and filter them, so each ISP got slower as others joined. The same rule written
-- as a range is an index condition: both ends are the ISP's id, or the whole range for system work.
-- With no scope set both ends are NULL and no row matches, as before.
CREATE OR REPLACE FUNCTION app_rls_lo() RETURNS uuid
  LANGUAGE sql STABLE AS $$ SELECT CASE WHEN coalesce(current_setting('app.bypass_rls', true), '') = 'on' THEN '00000000-0000-0000-0000-000000000000'::uuid ELSE nullif(current_setting('app.tenant_id', true), '')::uuid END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_rls_hi() RETURNS uuid
  LANGUAGE sql STABLE AS $$ SELECT CASE WHEN coalesce(current_setting('app.bypass_rls', true), '') = 'on' THEN 'ffffffff-ffff-ffff-ffff-ffffffffffff'::uuid ELSE nullif(current_setting('app.tenant_id', true), '')::uuid END $$;
--> statement-breakpoint
-- Tables where tenant_id may be NULL (NetPort's own rows) keep the old form: a range hides NULLs.
DO $$
DECLARE p record;
BEGIN
  FOR p IN
    SELECT c.relname, pol.polname
    FROM pg_policy pol
    JOIN pg_class c ON c.oid = pol.polrelid
    JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'tenant_id' AND a.attnotnull
    WHERE c.relnamespace = 'public'::regnamespace
      AND pg_get_expr(pol.polqual, pol.polrelid) = '(app_rls_bypass() OR (tenant_id = app_current_tenant()))'
  LOOP
    EXECUTE format('ALTER POLICY %I ON %I USING (tenant_id >= app_rls_lo() AND tenant_id <= app_rls_hi()) WITH CHECK (tenant_id >= app_rls_lo() AND tenant_id <= app_rls_hi())', p.polname, p.relname);
  END LOOP;
END $$;
