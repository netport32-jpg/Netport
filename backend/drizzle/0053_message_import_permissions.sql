-- Five new permissions: importing statements, and the Messages page (see, resend, balance, gateway).
SELECT set_config('app.bypass_rls', 'on', false);
--> statement-breakpoint
INSERT INTO permissions (code, module, label, description) VALUES
  ('payments.import', 'finance', 'Import statements', 'Upload an M-Pesa or bank statement, check the preview and credit the payments in it.'),
  ('messages.view', 'messages', 'See sent messages', 'See every SMS and email sent, what it cost and whether it arrived. Phone numbers are partly hidden.'),
  ('messages.resend', 'messages', 'Resend messages', 'Send a message that did not arrive again. It uses the message balance. Includes See sent messages.'),
  ('messages.wallet', 'messages', 'See message balance and top up', 'See the message balance, top-ups and charges, and pay NetPort for more.'),
  ('messages.gateways', 'messages', 'Change SMS gateway', 'Connect your own SMS gateway, set the sender name and the low balance level.')
ON CONFLICT (code) DO UPDATE SET module = EXCLUDED.module, label = EXCLUDED.label, description = EXCLUDED.description;
--> statement-breakpoint
-- Nobody loses anything: whoever could do it under a wider permission gets the new one too.
INSERT INTO staff_role_permissions (tenant_id, role_id, permission_code)
SELECT DISTINCT p.tenant_id, p.role_id, m.new_code
FROM staff_role_permissions p
JOIN (VALUES
  ('payments.approve', 'payments.import'),
  ('billing.manage',   'messages.wallet'),
  ('settings.manage',  'messages.view'),
  ('settings.manage',  'messages.gateways')
) AS m(old_code, new_code) ON m.old_code = p.permission_code
ON CONFLICT DO NOTHING;
--> statement-breakpoint
-- The standard roles follow the new templates.
INSERT INTO staff_role_permissions (tenant_id, role_id, permission_code)
SELECT r.tenant_id, r.id, p.code
FROM staff_roles r
JOIN (VALUES
  ('super_admin', 'payments.import'), ('super_admin', 'messages.view'), ('super_admin', 'messages.resend'),
  ('super_admin', 'messages.wallet'), ('super_admin', 'messages.gateways'),
  ('customer_service', 'messages.view'), ('customer_service', 'messages.resend'),
  ('accounting', 'payments.import'), ('accounting', 'messages.view'), ('accounting', 'messages.wallet'),
  ('marketing', 'messages.view'), ('marketing', 'messages.resend')
) AS p(slug, code) ON p.slug = r.slug
WHERE r.is_preset
ON CONFLICT DO NOTHING;
--> statement-breakpoint
SELECT set_config('app.bypass_rls', '', false);
