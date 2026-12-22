-- Permissions catch up with the console: Overview, Find a customer (search only), equipment,
-- paying NetPort, message templates and the hotspot login page get their own codes, and the
-- preset roles are tightened to what each team needs. Nobody loses a page they could open before,
-- except the two teams the new "Find a customer" code exists for (accounting, technical support),
-- whose preset roles stop browsing the full customer list.
SELECT set_config('app.bypass_rls', 'on', false);
--> statement-breakpoint
INSERT INTO permissions (code, module, label, description) VALUES
  ('overview.view',    'overview',  'See the Overview page',   'Open the Overview home page. Each card on it still needs its own permission.'),
  ('customers.search', 'customers', 'Find a customer',         'Search by name, phone, account number, MAC, IP or M-Pesa code and open the customer found. Cannot browse the full list.'),
  ('equipment.view',   'network',   'See equipment',           'See the equipment list: routers, ONTs and spares, where they are and who has them.'),
  ('equipment.manage', 'network',   'Change equipment',        'Add, edit, assign and remove equipment. Includes See equipment.'),
  ('billing.manage',   'settings',  'Pay NetPort',             'See and pay your NetPort plan invoices, change plan and buy SMS credits.'),
  ('templates.manage', 'messages',  'Change message templates','Create and edit the receipt, reminder and outage message templates.'),
  ('portal.manage',    'hotspot',   'Design the login page',   'Change the hotspot login page customers see, and which routers use which design.')
ON CONFLICT (code) DO UPDATE SET module = EXCLUDED.module, label = EXCLUDED.label, description = EXCLUDED.description;
--> statement-breakpoint
UPDATE permissions SET label = 'See all customers', description = 'Browse and filter the whole customer list, and lists like "paid but not online". Includes Find a customer.' WHERE code = 'customers.view';
--> statement-breakpoint
UPDATE permissions SET description = 'Routers and sites, customer devices, the network map and router updates. Read only.' WHERE code = 'network.view';
--> statement-breakpoint
UPDATE permissions SET description = 'Reboot routers, change Wi-Fi passwords, edit router links and draw on the network map.' WHERE code = 'network.manage';
--> statement-breakpoint
-- Every existing role could open the Today page, so every role keeps the Overview.
INSERT INTO staff_role_permissions (tenant_id, role_id, permission_code)
SELECT r.tenant_id, r.id, 'overview.view' FROM staff_roles r
ON CONFLICT DO NOTHING;
--> statement-breakpoint
-- Custom roles keep what they could do: equipment followed the network codes, paying NetPort and the
-- login page design followed business settings, templates followed campaign editing.
INSERT INTO staff_role_permissions (tenant_id, role_id, permission_code)
SELECT DISTINCT p.tenant_id, p.role_id, m.new_code
FROM staff_role_permissions p
JOIN (VALUES
  ('network.view',     'equipment.view'),
  ('network.manage',   'equipment.view'),
  ('network.manage',   'equipment.manage'),
  ('settings.manage',  'billing.manage'),
  ('settings.manage',  'portal.manage'),
  ('campaigns.manage', 'templates.manage')
) AS m(old_code, new_code) ON m.old_code = p.permission_code
ON CONFLICT DO NOTHING;
--> statement-breakpoint
-- Preset roles follow the new templates.
INSERT INTO staff_role_permissions (tenant_id, role_id, permission_code)
SELECT r.tenant_id, r.id, p.code
FROM staff_roles r
JOIN (VALUES
  ('super_admin', 'customers.search'), ('super_admin', 'equipment.view'), ('super_admin', 'equipment.manage'),
  ('super_admin', 'billing.manage'), ('super_admin', 'templates.manage'), ('super_admin', 'portal.manage'),
  ('customer_service', 'plans.view'),
  ('accounting', 'customers.search'), ('accounting', 'plans.view'), ('accounting', 'billing.manage'),
  ('marketing', 'templates.manage'), ('marketing', 'portal.manage'),
  ('tech_support', 'customers.search'), ('tech_support', 'equipment.view'), ('tech_support', 'equipment.manage')
) AS p(slug, code) ON p.slug = r.slug
WHERE r.is_preset
ON CONFLICT DO NOTHING;
--> statement-breakpoint
-- Accounting and technical support find customers by search; they no longer browse the whole list.
DELETE FROM staff_role_permissions p
USING staff_roles r
WHERE p.role_id = r.id AND r.is_preset AND r.slug IN ('accounting', 'tech_support') AND p.permission_code = 'customers.view';
--> statement-breakpoint
UPDATE staff_roles r SET description = d.description
FROM (VALUES
  ('customer_service', 'Front-line agents answering customers: tickets, chats and short goodwill extensions.'),
  ('accounting', 'Finance team: payments, refunds, reconciliation and paying NetPort. Finds customers by search only.'),
  ('marketing', 'Growth team: campaigns, promo codes, referrals, messages and the hotspot login page.'),
  ('tech_support', 'Network engineers: routers, outages, equipment and field jobs. Finds customers by search only.')
) AS d(slug, description)
WHERE r.is_preset AND r.slug = d.slug;
