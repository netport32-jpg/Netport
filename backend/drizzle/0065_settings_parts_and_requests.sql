-- "Change business settings" in five parts, a permission for new requests and moves, and one for many customers at once.
-- The old code stays: the version before this one still asks for it.
SELECT set_config('app.bypass_rls', 'on', false);
--> statement-breakpoint
INSERT INTO permissions (code, module, label, description) VALUES
  ('customers.bulk', 'customers', 'Change many customers at once', 'Change the package, area or expiry date of up to 500 customers, suspend or reactivate them, or send them a message, after a preview.'),
  ('requests.manage', 'customers', 'Manage new requests and moves', 'Work on people who want internet and on customers who move: add, call, mark covered or not, book the visit and close.'),
  ('settings.brand', 'settings', 'Business and brand', 'Name, logo, colours, fonts and support contacts.'),
  ('settings.payments', 'settings', 'Payment accounts', 'M-Pesa, Paystack and bank accounts, where payments go, missed payments and VAT.'),
  ('settings.app', 'settings', 'Customer app', 'How customers sign in, what the app offers, website, Android app, domain, status page and policies.'),
  ('settings.messages', 'settings', 'Automatic messages', 'Which messages go out, renewal reminders, the sender name and SMS gateways.'),
  ('settings.rules', 'settings', 'Service rules', 'New customers, package changes, extra fields, ticket and outage rules, connecting routers, NetPort support visits and legal holds.')
ON CONFLICT (code) DO UPDATE SET module = EXCLUDED.module, label = EXCLUDED.label, description = EXCLUDED.description;
--> statement-breakpoint
-- Nobody loses anything: whoever could do it under a wider permission gets the new one too.
INSERT INTO staff_role_permissions (tenant_id, role_id, permission_code)
SELECT DISTINCT p.tenant_id, p.role_id, m.new_code
FROM staff_role_permissions p
JOIN (VALUES
  ('settings.manage', 'settings.brand'), ('settings.manage', 'settings.payments'), ('settings.manage', 'settings.app'),
  ('settings.manage', 'settings.messages'), ('settings.manage', 'settings.rules'),
  ('customers.edit',  'requests.manage')
) AS m(old_code, new_code) ON m.old_code = p.permission_code
ON CONFLICT DO NOTHING;
--> statement-breakpoint
-- Changing many customers at once: owners only, until they give it to a role.
INSERT INTO staff_role_permissions (tenant_id, role_id, permission_code)
SELECT r.tenant_id, r.id, p.code
FROM staff_roles r
JOIN (VALUES
  ('super_admin', 'customers.bulk'), ('super_admin', 'requests.manage'), ('super_admin', 'settings.brand'), ('super_admin', 'settings.payments'),
  ('super_admin', 'settings.app'), ('super_admin', 'settings.messages'), ('super_admin', 'settings.rules'),
  ('customer_service', 'requests.manage')
) AS p(slug, code) ON p.slug = r.slug
WHERE r.is_preset
ON CONFLICT DO NOTHING;
--> statement-breakpoint
SELECT set_config('app.bypass_rls', '', false);
