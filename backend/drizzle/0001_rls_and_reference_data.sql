-- Row-level security (defense in depth) + reference data.
-- The API sets these per transaction:
--   select set_config('app.tenant_id', '<uuid>', true);   -- tenant-scoped work
--   select set_config('app.bypass_rls', 'on', true);       -- platform/system work (webhooks, workers, platform owner)
-- FORCE RLS applies to the table owner too, so the migrator itself runs in bypass mode.

SELECT set_config('app.bypass_rls', 'on', false);
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_current_tenant() RETURNS uuid
  LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('app.tenant_id', true), '')::uuid $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_rls_bypass() RETURNS boolean
  LANGUAGE sql STABLE AS $$ SELECT coalesce(current_setting('app.bypass_rls', true), '') = 'on' $$;
--> statement-breakpoint

-- Tables whose rows always belong to exactly one tenant.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'tenant_branding','tenant_settings','tenant_collection_accounts','tenant_bank_accounts',
    'staff_users','staff_roles','staff_role_permissions','staff_role_assignments','otp_codes',
    'customers','plans','subscriptions','invoices','payments','payment_events','reversal_requests',
    'customer_credits','ticket_categories','ticket_templates','tickets','ticket_events','notifications',
    'broadcasts','nas_devices','service_accounts','router_cpes','access_commands','vouchers',
    'voucher_redemptions','referral_programs','referrals','referral_rewards','campaigns','campaign_events',
    'feedback_requests','feedback_responses','platform_invoices',
    -- nullable tenant_id: rows without a tenant are only visible in bypass mode
    'audit_logs','invites','auth_tokens','sessions','mpesa_callbacks'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (app_rls_bypass() OR tenant_id = app_current_tenant()) WITH CHECK (app_rls_bypass() OR tenant_id = app_current_tenant())',
      t
    );
  END LOOP;
END $$;
--> statement-breakpoint

ALTER TABLE tenants ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE tenants FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON tenants
  USING (app_rls_bypass() OR id = app_current_tenant())
  WITH CHECK (app_rls_bypass() OR id = app_current_tenant());
--> statement-breakpoint

-- Platform-only tables: invisible unless running in bypass (platform/system) mode.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['platform_users','platform_dunning_rules'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY platform_only ON %I USING (app_rls_bypass()) WITH CHECK (app_rls_bypass())', t);
  END LOOP;
END $$;
--> statement-breakpoint

-- Runtime role grants (only if the dedicated non-owner role exists, e.g. local docker).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'netport_app') THEN
    EXECUTE 'GRANT USAGE ON SCHEMA public TO netport_app';
    EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO netport_app';
    EXECUTE 'GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO netport_app';
    EXECUTE 'ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO netport_app';
    EXECUTE 'ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO netport_app';
  END IF;
END $$;
--> statement-breakpoint

-- Permission catalogue (mirror of src/lib/rbac.ts PERMISSIONS).
INSERT INTO permissions (code, module, label, description) VALUES
  ('customers.view','customers','View customers','See customer directory and profiles.'),
  ('customers.edit','customers','Edit customers','Update profile details and contact info.'),
  ('customers.suspend','customers','Suspend / reactivate','Change account status.'),
  ('plans.view','plans','View plans','Browse package catalogue.'),
  ('plans.manage','plans','Manage plans','Create, edit, and retire plans.'),
  ('payments.view','finance','View payments','Browse the payment ledger.'),
  ('payments.refund','finance','Request / approve reversals','Raise and decide maker-checker reversal requests.'),
  ('payments.approve','finance','Approve manual','Mark manual / bank payments as received.'),
  ('payments.export','finance','Export ledger','Download CSV / PDF reports.'),
  ('finance.view','finance','Finance dashboard','Revenue, churn, MRR insights.'),
  ('tickets.view','support','View tickets','See the ticket queue.'),
  ('tickets.respond','support','Respond to tickets','Add comments and updates.'),
  ('tickets.resolve','support','Resolve tickets','Close and reopen tickets.'),
  ('network.view','network','Network ops','Outage map and router tools.'),
  ('network.manage','network','Manage network','Run suspend/restore, router and Wi-Fi commands; edit NAS devices.'),
  ('campaigns.view','marketing','View campaigns','Read campaign list and analytics.'),
  ('campaigns.manage','marketing','Manage campaigns','Create and schedule campaigns.'),
  ('vouchers.view','marketing','View vouchers','Browse voucher catalogue and redemptions.'),
  ('vouchers.manage','marketing','Manage vouchers','Create, assign, and disable vouchers.'),
  ('broadcasts.send','marketing','Send broadcasts','Push announcements to segments.'),
  ('analytics.view','marketing','View analytics','Operational and growth dashboards.'),
  ('settings.manage','system','Manage settings','Branding, providers, integrations.'),
  ('staff.view','system','View staff','See team directory.'),
  ('staff.manage','system','Manage staff','Invite, suspend, assign roles.'),
  ('roles.manage','system','Manage roles','Create roles and edit permissions.'),
  ('audit.view','system','View audit log','Inspect privileged actions.'),
  ('feedback.view','support','View feedback','Browse CSAT/NPS responses and dashboards.'),
  ('feedback.request','support','Request feedback','Send manual feedback requests.'),
  ('referrals.view','marketing','View referrals','See referral leaderboard and activity.'),
  ('referrals.manage','marketing','Manage referrals','Configure programs and rewards.')
ON CONFLICT (code) DO UPDATE SET module = EXCLUDED.module, label = EXCLUDED.label, description = EXCLUDED.description;
--> statement-breakpoint

-- NetPort's own subscription tiers for ISPs (KES / month). Editable by the platform owner.
INSERT INTO platform_plans (id, name, price_kes, customer_cap, deployment, features, sort_order) VALUES
  ('starter','Starter',2500,250,'shared','["Up to 250 subscribers","M-Pesa Paybill/Till collection","Email support"]'::jsonb,1),
  ('growth','Growth',7500,1500,'shared','["Up to 1,500 subscribers","White-label branding & subdomain","Router self-service","Priority support"]'::jsonb,2),
  ('scale','Scale',20000,7500,'hybrid','["Up to 7,500 subscribers","Multiple NAS / core routers","TR-069 ACS integration","99.9% uptime target"]'::jsonb,3),
  ('enterprise','Enterprise',60000,100000,'dedicated','["Custom subscriber volume","Dedicated infrastructure option","Named success manager"]'::jsonb,4)
ON CONFLICT (id) DO NOTHING;
--> statement-breakpoint

INSERT INTO platform_dunning_rules (name, days_overdue, channel, action, enabled) VALUES
  ('Friendly reminder',3,'email','remind',true),
  ('Second notice',7,'email','warn',true),
  ('SMS escalation',14,'sms','warn',true),
  ('Auto-suspend workspace',30,'in_app','suspend',false);
