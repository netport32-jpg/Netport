ALTER TABLE "platform_plans" ADD COLUMN "minimum_kes" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "platform_plans" ADD COLUMN "volume_from" integer;--> statement-breakpoint
ALTER TABLE "platform_plans" ADD COLUMN "volume_rate_kes" integer;--> statement-breakpoint
-- Catalogue prices from docs/MASTER_PLAN.md §14.1 (editable in Platform -> Plans). Agreed per-ISP rates are not touched.
UPDATE platform_plans SET name = 'Starter', billing_model = 'active_plus_hotspot', price_kes = 25, percent_bps = 250, minimum_kes = 1000,
  volume_from = NULL, volume_rate_kes = NULL, customer_cap = 500, router_limit = 3, staff_limit = 3, site_limit = 1, deployment = 'shared',
  feature_keys = ARRAY['hotspot'],
  features = '["Up to 500 active customers","3 routers, 1 site, 3 staff","PPPoE and Wi-Fi hotspot","M-Pesa, customer app and SMS"]'::jsonb WHERE id = 'starter';--> statement-breakpoint
UPDATE platform_plans SET name = 'Growth', billing_model = 'active_plus_hotspot', price_kes = 20, percent_bps = 200, minimum_kes = 5000,
  volume_from = 1500, volume_rate_kes = 15, customer_cap = 1000000, router_limit = NULL, staff_limit = NULL, site_limit = NULL, deployment = 'shared',
  feature_keys = ARRAY['hotspot','resellers','outage_credits'],
  features = '["Everything in Starter","No limit on customers, routers, sites or staff","Resellers and vouchers","Automatic outage credits"]'::jsonb WHERE id = 'growth';--> statement-breakpoint
UPDATE platform_plans SET name = 'Pro', billing_model = 'active_plus_hotspot', price_kes = 25, percent_bps = 200, minimum_kes = 15000,
  volume_from = 1500, volume_rate_kes = 20, customer_cap = 1000000, router_limit = NULL, staff_limit = NULL, site_limit = NULL, deployment = 'shared',
  feature_keys = ARRAY['hotspot','resellers','outage_credits','whatsapp','ai_agent','android_app','custom_domain','white_label'],
  features = '["Everything in Growth","WhatsApp and the support assistant","Your own Android app and domain","No NetPort name on your pages"]'::jsonb WHERE id = 'scale';--> statement-breakpoint
-- Large ISPs get an agreed rate instead of a catalogue plan. ISPs already on it keep it.
UPDATE platform_plans SET is_active = false WHERE id = 'enterprise';
