| Method | Path | Access |
| --- | --- | --- |
| GET | `/.well-known/assetlinks.json` | public |
| GET | `/access-vouchers/batches` | staff: access_codes.view |
| POST | `/access-vouchers/batches` | staff: access_codes.manage |
| GET | `/access-vouchers/batches/:id` | staff: access_codes.view |
| GET | `/access-vouchers/batches/:id/codes` | staff: access_codes.manage |
| POST | `/access-vouchers/batches/:id/extend` | staff: access_codes.manage |
| POST | `/access-vouchers/batches/:id/void` | staff: access_codes.manage |
| POST | `/access-vouchers/lookup` | staff: access_codes.view |
| POST | `/access-vouchers/sell` | staff: access_codes.manage |
| GET | `/access-vouchers/stats` | staff: access_codes.view |
| POST | `/access-vouchers/vouchers/:id/void` | staff: access_codes.manage |
| GET | `/analytics/admin` | staff: analytics.view |
| GET | `/analytics/agents` | staff: resellers.view or analytics.view |
| GET | `/analytics/business` | staff: analytics.view |
| POST | `/analytics/insights` | staff: analytics.view |
| GET | `/analytics/team` | staff: analytics.view |
| GET | `/approvals` | staff: customers.extend |
| POST | `/approvals/:id/approve` | staff: customers.extend |
| POST | `/approvals/:id/cancel` | staff: customers.extend |
| POST | `/approvals/:id/reject` | staff: customers.extend |
| GET | `/assistant/credits/ledger` | staff: assistant.manage |
| GET | `/assistant/knowledge` | staff: assistant.manage |
| DELETE | `/assistant/knowledge/:id` | staff: assistant.manage |
| POST | `/assistant/knowledge/:id/refresh` | staff: assistant.manage |
| POST | `/assistant/knowledge/file` | staff: assistant.manage |
| POST | `/assistant/knowledge/search` | staff: assistant.manage |
| POST | `/assistant/knowledge/text` | staff: assistant.manage |
| POST | `/assistant/knowledge/url` | staff: assistant.manage |
| GET | `/assistant/settings` | staff: assistant.manage or inbox.view |
| PATCH | `/assistant/settings` | staff: assistant.manage |
| GET | `/assistant/settings/provider-models` | staff: assistant.manage |
| POST | `/assistant/settings/test-key` | staff: assistant.manage |
| GET | `/assistant/usage` | staff: assistant.manage or inbox.view |
| GET | `/audit` | staff: audit.view |
| GET | `/auth/captcha` | public |
| POST | `/auth/email/resend` | public |
| POST | `/auth/email/verify` | public |
| GET | `/auth/invites/:token` | public |
| POST | `/auth/invites/accept` | public |
| POST | `/auth/login/enroll/passkey` | public |
| POST | `/auth/login/enroll/passkey/options` | public |
| POST | `/auth/login/enroll/totp` | public |
| POST | `/auth/login/enroll/totp/confirm` | public |
| POST | `/auth/login/mfa` | public |
| POST | `/auth/login/mfa/passkey-options` | public |
| POST | `/auth/login/workspace` | public |
| POST | `/auth/logout` | public |
| GET | `/auth/me` | platform_owner, staff, subscriber |
| GET | `/auth/mfa` | staff, platform_owner |
| DELETE | `/auth/mfa/factors/:id` | staff, platform_owner |
| PATCH | `/auth/mfa/factors/:id` | staff, platform_owner |
| POST | `/auth/mfa/passkeys` | staff, platform_owner |
| POST | `/auth/mfa/passkeys/options` | staff, platform_owner |
| POST | `/auth/mfa/recovery-codes` | staff, platform_owner |
| POST | `/auth/mfa/totp` | staff, platform_owner |
| POST | `/auth/mfa/totp/confirm` | staff, platform_owner |
| POST | `/auth/otp/request` | public |
| POST | `/auth/otp/verify` | public |
| POST | `/auth/password/change` | platform_owner, staff, subscriber |
| POST | `/auth/password/forgot` | public |
| POST | `/auth/password/reset` | public |
| POST | `/auth/platform/login` | public |
| PATCH | `/auth/preferences` | staff |
| POST | `/auth/refresh` | public |
| POST | `/auth/reseller/login` | public |
| GET | `/auth/sessions` | staff, platform_owner, subscriber, reseller |
| DELETE | `/auth/sessions/:id` | staff, platform_owner, subscriber, reseller |
| POST | `/auth/sessions/revoke-others` | staff, platform_owner, subscriber, reseller |
| POST | `/auth/staff/login` | public |
| POST | `/auth/step-up` | staff, platform_owner |
| POST | `/auth/step-up/options` | staff, platform_owner |
| POST | `/auth/subscriber/forgot-password` | public |
| POST | `/auth/subscriber/login` | public |
| POST | `/auth/subscriber/reset-password` | public |
| POST | `/auth/subscriber/set-password` | public |
| GET | `/broadcasts` | staff: broadcasts.send |
| POST | `/broadcasts` | staff: broadcasts.send |
| GET | `/broadcasts/audience` | staff: broadcasts.send |
| GET | `/campaigns` | staff: campaigns.view |
| POST | `/campaigns` | staff: campaigns.manage |
| DELETE | `/campaigns/:id` | staff: campaigns.manage |
| PATCH | `/campaigns/:id` | staff: campaigns.manage |
| GET | `/campaigns/:id/analytics` | staff: campaigns.view |
| POST | `/campaigns/:id/pause` | staff: campaigns.manage |
| GET | `/campaigns/kpis` | staff: campaigns.view |
| GET | `/compensation` | staff: compensation.manage or compensation.approve |
| POST | `/compensation` | staff: compensation.manage |
| DELETE | `/compensation/:id` | staff: compensation.manage |
| GET | `/compensation/:id` | staff: compensation.manage or compensation.approve |
| PATCH | `/compensation/:id` | staff: compensation.manage |
| GET | `/compensation/:id/customers` | staff: compensation.manage or compensation.approve |
| POST | `/compensation/:id/decide` | staff: compensation.approve |
| POST | `/compensation/:id/request` | staff: compensation.manage |
| GET | `/compensation/customers/:customerId` | staff: customers.view |
| GET | `/compensation/policy` | staff: compensation.manage or compensation.approve |
| PUT | `/compensation/policy` | staff: settings.manage |
| POST | `/compensation/preview` | staff: compensation.manage |
| GET | `/compliance/export.csv` | staff: compliance.export |
| GET | `/compliance/report` | staff: compliance.export |
| GET | `/custom-fields` | staff: customers.view |
| POST | `/custom-fields` | staff: settings.manage |
| PATCH | `/custom-fields/:id` | staff: settings.manage |
| POST | `/custom-fields/:id/archive` | staff: settings.manage |
| GET | `/customers` | staff: customers.view |
| POST | `/customers` | staff: customers.edit |
| GET | `/customers/:customerId/catalog` | staff: plans.view + customers.view |
| DELETE | `/customers/:customerId/router` | staff: network.manage |
| GET | `/customers/:customerId/router` | staff: network.view |
| PUT | `/customers/:customerId/router` | staff: network.manage |
| POST | `/customers/:customerId/router/reboot` | staff: network.manage |
| POST | `/customers/:customerId/router/wifi-password` | staff: network.manage |
| GET | `/customers/:customerId/service-accounts` | staff: network.view |
| DELETE | `/customers/:id` | staff: customers.edit |
| GET | `/customers/:id` | staff: customers.view |
| PATCH | `/customers/:id` | staff: customers.edit |
| POST | `/customers/:id/credit` | staff: customers.edit + payments.approve |
| GET | `/customers/:id/devices` | staff: customers.view |
| DELETE | `/customers/:id/devices/:deviceId` | staff: customers.edit |
| POST | `/customers/:id/extend` | staff: customers.extend |
| GET | `/customers/:id/marketing-consent` | staff: customers.view |
| PUT | `/customers/:id/marketing-consent` | staff: customers.edit |
| DELETE | `/customers/:id/plan-change` | staff: customers.edit |
| GET | `/customers/:id/plan-change/quote` | staff: customers.view |
| GET | `/customers/:id/plan-changes` | staff: customers.view |
| GET | `/customers/:id/plan-overrides` | staff: customers.view + plans.view |
| PUT | `/customers/:id/plan-overrides` | staff: customers.edit + plans.manage |
| POST | `/customers/:id/portal-password` | staff: customers.edit |
| GET | `/customers/:id/sessions` | staff: customers.view + network.view |
| POST | `/customers/:id/sessions/:sessionId/kick` | staff: network.manage |
| GET | `/customers/:id/statement` | staff: customers.view |
| PATCH | `/customers/:id/status` | staff: customers.suspend |
| POST | `/customers/:id/subscription` | staff: customers.edit |
| GET | `/customers/:id/timeline` | staff: customers.view |
| GET | `/customers/:id/usage` | staff: customers.view |
| GET | `/customers/:id/usage/sessions` | staff: customers.view |
| GET | `/dashboard/paid-not-online` | staff: customers.view |
| POST | `/dashboard/renewals/remind` | staff: customers.view + broadcasts.send |
| GET | `/dashboard/renewals/remind-estimate` | staff: customers.view + broadcasts.send |
| GET | `/dashboard/today` | staff |
| GET | `/entitlements` | staff |
| GET | `/feedback/kpis` | staff: feedback.view |
| GET | `/feedback/requests` | staff: feedback.view |
| POST | `/feedback/requests` | staff: feedback.request |
| POST | `/feedback/requests/reminders` | staff: feedback.request |
| GET | `/feedback/responses` | staff: feedback.view |
| GET | `/health` | public |
| GET | `/imports` | staff: customers.import |
| POST | `/imports` | staff: customers.import |
| GET | `/imports/:id` | staff: customers.import |
| GET | `/imports/:id/errors.csv` | staff: customers.import |
| POST | `/imports/:id/undo` | staff: customers.import |
| POST | `/imports/dry-run` | staff: customers.import |
| POST | `/imports/fields` | staff: customers.import |
| GET | `/imports/mappings` | staff: customers.import |
| POST | `/imports/mappings` | staff: customers.import |
| DELETE | `/imports/mappings/:id` | staff: customers.import |
| GET | `/inbox` | staff: inbox.view |
| GET | `/inbox/:id` | staff: inbox.view |
| POST | `/inbox/:id/close` | staff: inbox.reply |
| POST | `/inbox/:id/release` | staff: inbox.reply |
| POST | `/inbox/:id/reply` | staff: inbox.reply |
| POST | `/inbox/:id/take` | staff: inbox.reply |
| GET | `/inbox/customers/:customerId` | staff: inbox.view |
| GET | `/incidents` | staff: network.view or network.incidents or tickets.view |
| POST | `/incidents` | staff: network.incidents |
| GET | `/incidents/:id` | staff: network.view or network.incidents or tickets.view |
| PATCH | `/incidents/:id` | staff: network.incidents |
| GET | `/incidents/:id/affected` | staff: network.view or network.incidents or tickets.view |
| POST | `/incidents/:id/notify` | staff: network.incidents |
| GET | `/incidents/:id/notify-estimate` | staff: network.incidents |
| POST | `/incidents/:id/page` | staff: network.incidents |
| GET | `/incidents/on-call` | staff: network.view |
| PUT | `/incidents/on-call/sites/:siteId` | staff: network.incidents |
| GET | `/incidents/settings` | staff: network.view |
| PUT | `/incidents/settings` | staff: settings.manage |
| GET | `/jobs` | staff: jobs.view or jobs.work |
| POST | `/jobs` | staff: jobs.manage |
| GET | `/jobs/:id` | staff: jobs.view or jobs.work |
| PATCH | `/jobs/:id` | staff: jobs.manage |
| PUT | `/jobs/:id/checklist/:itemId` | staff: jobs.work or jobs.manage |
| POST | `/jobs/:id/complete` | staff: jobs.work or jobs.manage |
| POST | `/jobs/:id/confirm-code` | staff: jobs.work or jobs.manage |
| PUT | `/jobs/:id/materials` | staff: jobs.work or jobs.manage |
| POST | `/jobs/:id/notes` | staff: jobs.work or jobs.manage |
| POST | `/jobs/:id/photos` | staff: jobs.work or jobs.manage |
| GET | `/jobs/:id/photos/:index` | staff: jobs.view or jobs.work |
| POST | `/jobs/:id/status` | staff: jobs.work or jobs.manage |
| GET | `/me` | subscriber |
| PATCH | `/me` | subscriber |
| GET | `/me/assistant` | subscriber |
| POST | `/me/assistant/messages` | subscriber |
| GET | `/me/campaigns` | subscriber |
| POST | `/me/campaigns/:id/track` | subscriber |
| GET | `/me/credit` | subscriber |
| GET | `/me/devices` | subscriber |
| DELETE | `/me/devices/:deviceId` | subscriber |
| PATCH | `/me/devices/:deviceId` | subscriber |
| POST | `/me/feedback` | subscriber |
| GET | `/me/feedback/requests` | subscriber |
| GET | `/me/incidents` | subscriber |
| GET | `/me/invoices` | subscriber |
| GET | `/me/jobs` | subscriber |
| POST | `/me/jobs/:id/confirm` | subscriber |
| GET | `/me/notifications` | subscriber |
| POST | `/me/notifications/:id/read` | subscriber |
| POST | `/me/notifications/read-all` | subscriber |
| GET | `/me/payment-instructions` | subscriber |
| GET | `/me/payments` | subscriber |
| GET | `/me/payments/:id/receipt.pdf` | subscriber |
| POST | `/me/payments/claim` | subscriber |
| POST | `/me/plan-change/cancel` | subscriber |
| GET | `/me/plan-change/quote` | subscriber |
| GET | `/me/referrals` | subscriber |
| GET | `/me/referrals/code` | subscriber |
| GET | `/me/referrals/rewards` | subscriber |
| GET | `/me/router` | subscriber |
| GET | `/me/router/commands/:id` | subscriber |
| POST | `/me/router/wifi-password` | subscriber |
| GET | `/me/sessions` | subscriber |
| GET | `/me/sessions/live` | subscriber |
| GET | `/me/staff/:code` | subscriber |
| GET | `/me/statement` | subscriber |
| GET | `/me/subscription` | subscriber |
| PATCH | `/me/subscription` | subscriber |
| GET | `/me/tickets` | subscriber |
| GET | `/me/usage` | subscriber |
| GET | `/me/vouchers` | subscriber |
| POST | `/me/vouchers/quote` | subscriber |
| GET | `/message-templates` | staff: broadcasts.send |
| POST | `/message-templates` | staff: campaigns.manage |
| DELETE | `/message-templates/:id` | staff: campaigns.manage |
| PATCH | `/message-templates/:id` | staff: campaigns.manage |
| GET | `/message-templates/meta` | staff: broadcasts.send |
| POST | `/message-templates/preview` | staff: campaigns.manage |
| GET | `/messaging/credits` | staff: settings.manage |
| POST | `/messaging/credits/estimate` | staff: broadcasts.send |
| GET | `/messaging/credits/ledger` | staff: settings.manage |
| POST | `/messaging/credits/recharge-request` | staff: settings.manage |
| GET | `/messaging/delivery-logs` | staff: settings.manage |
| GET | `/network/commands` | staff: network.view |
| GET | `/network/commands/:id` | staff: network.view |
| GET | `/network/discoveries` | staff: network.view |
| POST | `/network/discoveries` | staff: network.manage + settings.manage |
| GET | `/network/discoveries/:id` | staff: network.view |
| POST | `/network/discoveries/:id/import` | staff: network.manage + customers.edit |
| GET | `/network/equipment` | staff: network.view |
| POST | `/network/equipment` | staff: network.manage |
| DELETE | `/network/equipment/:id` | staff: network.manage |
| PATCH | `/network/equipment/:id` | staff: network.manage |
| GET | `/network/map` | staff: network.view |
| POST | `/network/map/nodes` | staff: network.manage |
| DELETE | `/network/map/nodes/:id` | staff: network.manage |
| PATCH | `/network/map/nodes/:id` | staff: network.manage |
| POST | `/network/map/routes` | staff: network.manage |
| DELETE | `/network/map/routes/:id` | staff: network.manage |
| PATCH | `/network/map/routes/:id` | staff: network.manage |
| GET | `/network/nas` | staff: network.view |
| POST | `/network/nas` | staff: network.manage + settings.manage |
| DELETE | `/network/nas/:id` | staff: network.manage + settings.manage |
| PATCH | `/network/nas/:id` | staff: network.manage + settings.manage |
| GET | `/network/nas/:id/removal-check` | staff: network.manage |
| POST | `/network/nas/:id/test` | staff: network.manage |
| GET | `/network/routers` | staff: network.view |
| POST | `/network/routers` | staff: network.manage + settings.manage |
| GET | `/network/routers/:id/onboarding` | staff: network.view |
| POST | `/network/routers/:id/onboarding-token` | staff: network.manage + settings.manage |
| GET | `/network/routers/:id/removal-script` | staff: network.manage |
| POST | `/network/routers/check-config` | staff: network.view |
| GET | `/network/routers/setup-info` | staff: network.view |
| POST | `/network/service-accounts` | staff: network.manage |
| DELETE | `/network/service-accounts/:id` | staff: network.manage |
| POST | `/network/service-accounts/:id/restore` | staff: network.manage |
| POST | `/network/service-accounts/:id/suspend` | staff: network.manage |
| GET | `/network/sites` | staff: network.view |
| POST | `/network/sites` | staff: network.manage |
| DELETE | `/network/sites/:id` | staff: network.manage |
| PATCH | `/network/sites/:id` | staff: network.manage |
| GET | `/network/updates` | staff: network.view |
| GET | `/network/updates/changelog` | staff: network.view |
| GET | `/network/updates/releases` | staff: network.view |
| GET | `/network/updates/runs` | staff: network.view |
| POST | `/network/updates/runs` | staff: network.updates |
| GET | `/network/updates/runs/:id` | staff: network.view |
| POST | `/network/updates/runs/:id/cancel` | staff: network.updates |
| POST | `/network/updates/runs/:id/resume` | staff: network.updates |
| PUT | `/network/updates/settings` | staff: settings.manage |
| POST | `/onboarding/signup` | public |
| GET | `/onboarding/slug-availability` | public |
| GET | `/payments` | staff: payments.view |
| GET | `/payments/:id` | subscriber, staff |
| POST | `/payments/:id/approve` | staff: payments.approve |
| POST | `/payments/:id/dev-simulate` | subscriber, staff |
| GET | `/payments/:id/receipt.pdf` | staff: payments.view |
| POST | `/payments/:id/reject` | staff: payments.approve |
| POST | `/payments/:id/reversals` | staff: payments.refund |
| GET | `/payments/collections` | staff: payments.view |
| GET | `/payments/export.csv` | staff: payments.view + payments.export |
| POST | `/payments/initiate` | subscriber, staff |
| POST | `/payments/manual` | staff: payments.approve |
| GET | `/payments/reversals` | staff: payments.refund |
| POST | `/payments/reversals/:id/approve` | staff: payments.refund + payments.approve |
| POST | `/payments/reversals/:id/complete` | staff: payments.refund |
| POST | `/payments/reversals/:id/reject` | staff: payments.refund + payments.approve |
| GET | `/payments/routes` | staff: settings.manage |
| PUT | `/payments/routes` | staff: settings.manage |
| POST | `/payments/statements/import` | staff: payments.approve |
| GET | `/payments/suspense` | staff: payments.view |
| GET | `/permissions` | staff: roles.manage |
| GET | `/plans` | staff, subscriber |
| POST | `/plans` | staff: plans.manage |
| DELETE | `/plans/:id` | staff: plans.manage |
| PATCH | `/plans/:id` | staff: plans.manage |
| GET | `/plans/:id/allowlist` | staff: plans.view |
| PUT | `/plans/:id/allowlist` | staff: plans.manage |
| POST | `/platform/assistant/tenants/:id/credit` | platform_owner |
| GET | `/platform/assistant/usage` | platform_owner |
| GET | `/platform/audit` | platform_owner |
| POST | `/platform/billing/approve` | platform_owner |
| POST | `/platform/billing/auto-suspend` | platform_owner |
| POST | `/platform/billing/dunning/run` | platform_owner |
| POST | `/platform/billing/generate-monthly` | platform_owner |
| POST | `/platform/billing/lifecycle/run` | platform_owner |
| GET | `/platform/dunning-rules` | platform_owner |
| PUT | `/platform/dunning-rules` | platform_owner |
| DELETE | `/platform/dunning-rules/:id` | platform_owner |
| GET | `/platform/health` | platform_owner |
| GET | `/platform/invoices` | platform_owner |
| POST | `/platform/invoices` | platform_owner |
| PATCH | `/platform/invoices/:id` | platform_owner |
| POST | `/platform/invoices/:id/mark-paid` | platform_owner |
| POST | `/platform/invoices/:id/void` | platform_owner |
| GET | `/platform/messaging/usage` | platform_owner |
| GET | `/platform/metrics` | platform_owner |
| GET | `/platform/owners` | platform_owner |
| POST | `/platform/owners/invite` | platform_owner |
| GET | `/platform/payments` | platform_owner |
| POST | `/platform/payments/:id/approve` | platform_owner |
| POST | `/platform/payments/:id/reject` | platform_owner |
| GET | `/platform/plans` | platform_owner |
| PATCH | `/platform/plans/:id` | platform_owner |
| GET | `/platform/receiving` | platform_owner |
| PUT | `/platform/receiving` | platform_owner |
| GET | `/platform/security` | platform_owner |
| GET | `/platform/status-posts` | platform_owner |
| POST | `/platform/status-posts` | platform_owner |
| PATCH | `/platform/status-posts/:id` | platform_owner |
| GET | `/platform/support-access` | platform_owner |
| POST | `/platform/support-access` | platform_owner |
| POST | `/platform/support-access/:id/end` | platform_owner |
| POST | `/platform/support-access/:id/session` | platform_owner |
| POST | `/platform/support-access/incident` | platform_owner |
| GET | `/platform/tenants` | platform_owner |
| POST | `/platform/tenants` | platform_owner |
| DELETE | `/platform/tenants/:id` | platform_owner |
| GET | `/platform/tenants/:id` | platform_owner |
| PATCH | `/platform/tenants/:id` | platform_owner |
| POST | `/platform/tenants/:id/billing-override` | platform_owner |
| POST | `/platform/tenants/:id/cancel-purge` | platform_owner |
| PUT | `/platform/tenants/:id/entitlements` | platform_owner |
| POST | `/platform/tenants/:id/extend-grace` | platform_owner |
| GET | `/platform/tenants/:id/messaging` | platform_owner |
| POST | `/platform/tenants/:id/messaging/credit` | platform_owner |
| POST | `/platform/tenants/:id/messaging/debit` | platform_owner |
| PATCH | `/platform/tenants/:id/messaging/pricing` | platform_owner |
| POST | `/platform/tenants/:id/messaging/topup-mpesa` | platform_owner |
| POST | `/platform/tenants/:id/plan` | platform_owner |
| POST | `/platform/tenants/:id/reactivate` | platform_owner |
| POST | `/platform/tenants/:id/suspend` | platform_owner |
| GET | `/platform/tenants/:id/usage` | platform_owner |
| GET | `/platform/tenants/:id/users` | platform_owner |
| GET | `/platform/tenants/export.csv` | platform_owner |
| GET | `/portal-themes` | staff: settings.manage |
| POST | `/portal-themes` | staff: settings.manage |
| DELETE | `/portal-themes/:id` | staff: settings.manage |
| PATCH | `/portal-themes/:id` | staff: settings.manage |
| POST | `/portal-themes/:id/default` | staff: settings.manage |
| PUT | `/portal-themes/assignments` | staff: settings.manage |
| POST | `/portal/:nasId/claim` | public |
| POST | `/portal/:nasId/claim/verify` | public |
| GET | `/portal/:nasId/config` | public |
| POST | `/portal/:nasId/connect` | public |
| POST | `/portal/:nasId/purchase` | public |
| POST | `/portal/:nasId/voucher` | public |
| POST | `/portal/session/remove-device` | public |
| POST | `/portal/session/status` | public |
| GET | `/public/embed/:file` | public |
| GET | `/public/embed/:slug/config` | public |
| GET | `/public/manifest/:file` | public |
| GET | `/public/plans` | public |
| GET | `/public/referrals/:code` | public |
| POST | `/public/referrals/attribute` | public |
| GET | `/public/status` | public |
| GET | `/public/status/platform` | public |
| GET | `/public/tenant` | public |
| GET | `/public/tenant-branding` | public |
| GET | `/public/twa/:file` | public |
| GET | `/public/uploads/tenants/:tenantId/:file` | public |
| GET | `/r/:file` | public |
| GET | `/r/agent/grace.rsc` | public |
| GET | `/r/d/:file` | public |
| POST | `/r/discovery/finish/:parts/:size` | public |
| POST | `/r/discovery/part/:part/:size` | public |
| POST | `/r/heartbeat` | public |
| GET | `/r/portal/:nasId/login.html` | public |
| POST | `/r/register` | public |
| POST | `/radius/accounting` | public |
| POST | `/radius/authorize` | public |
| GET | `/radius/client` | public |
| GET | `/ready` | public |
| GET | `/referrals` | staff: referrals.view |
| GET | `/referrals/kpis` | staff: referrals.view |
| GET | `/referrals/program` | staff, subscriber |
| PUT | `/referrals/program` | staff: referrals.manage |
| GET | `/reseller/batches` | reseller |
| POST | `/reseller/batches` | reseller |
| GET | `/reseller/batches/:id/codes` | reseller |
| GET | `/reseller/ledger` | reseller |
| GET | `/reseller/me` | reseller |
| POST | `/reseller/password` | reseller |
| GET | `/reseller/sales` | reseller |
| POST | `/reseller/sell` | reseller |
| POST | `/reseller/vouchers/:id/void` | reseller |
| GET | `/resellers` | staff: resellers.view |
| POST | `/resellers` | staff: resellers.manage |
| GET | `/resellers/:id` | staff: resellers.view |
| PATCH | `/resellers/:id` | staff: resellers.manage |
| POST | `/resellers/:id/entries` | staff: resellers.manage |
| GET | `/resellers/:id/ledger` | staff: resellers.view |
| PUT | `/resellers/:id/prices` | staff: resellers.manage |
| POST | `/resellers/:id/reset-password` | staff: resellers.manage |
| GET | `/resellers/report` | staff: resellers.view |
| GET | `/roles` | staff: staff.view |
| DELETE | `/roles/:id` | staff: roles.manage |
| PUT | `/roles/:id/limits` | staff: roles.manage |
| PUT | `/roles/:id/permissions` | staff: roles.manage |
| POST | `/roles/clone` | staff: roles.manage |
| GET | `/saas-billing` | staff: settings.manage |
| POST | `/saas-billing/checkout/:reference/confirm` | staff: settings.manage |
| POST | `/saas-billing/invoices/:id/checkout` | staff: settings.manage |
| POST | `/saas-billing/invoices/:id/claim` | staff: settings.manage |
| POST | `/saas-billing/invoices/:id/stk` | staff: settings.manage |
| GET | `/saas-billing/payments` | staff: settings.manage |
| GET | `/saas-billing/payments/:id` | staff: settings.manage |
| POST | `/saas-billing/payments/:id/claim` | staff: settings.manage |
| POST | `/saas-billing/plan` | staff: settings.manage |
| POST | `/saas-billing/plan/:tier/checkout` | staff: settings.manage |
| POST | `/saas-billing/plan/:tier/claim` | staff: settings.manage |
| GET | `/saas-billing/plan/:tier/quote` | staff: settings.manage |
| POST | `/saas-billing/plan/:tier/stk` | staff: settings.manage |
| GET | `/saas-billing/receiving` | staff: settings.manage |
| POST | `/saas-billing/sms-credits/checkout` | staff: settings.manage |
| POST | `/saas-billing/sms-credits/claim` | staff: settings.manage |
| POST | `/saas-billing/sms-credits/estimate` | staff: settings.manage |
| POST | `/saas-billing/sms-credits/stk` | staff: settings.manage |
| GET | `/search` | staff: customers.view |
| POST | `/service-accounts/:id/password` | staff: network.manage |
| POST | `/service-accounts/:id/reveal` | staff: customers.view + credentials.reveal |
| GET | `/sms-gateways` | staff: settings.manage |
| POST | `/sms-gateways` | staff: settings.manage |
| DELETE | `/sms-gateways/:id` | staff: settings.manage |
| PATCH | `/sms-gateways/:id` | staff: settings.manage |
| PUT | `/sms-gateways/:id/connection` | staff: settings.manage |
| POST | `/sms-gateways/:id/test` | staff: settings.manage |
| GET | `/sms-gateways/inbound` | staff: settings.manage |
| GET | `/sms-gateways/presets` | staff: settings.manage |
| POST | `/sms-gateways/preview` | staff: settings.manage |
| GET | `/staff` | staff: staff.view |
| PATCH | `/staff/:id` | staff: staff.manage |
| POST | `/staff/:id/mfa/reset` | staff: staff.manage |
| POST | `/staff/:id/resend-invite` | staff: staff.manage |
| GET | `/staff/:id/sessions` | staff: staff.manage |
| POST | `/staff/:id/sessions/revoke` | staff: staff.manage |
| POST | `/staff/:id/status` | staff: staff.manage |
| POST | `/staff/invite` | staff: staff.manage |
| GET | `/status-page/settings` | staff: settings.manage |
| PUT | `/status-page/settings` | staff: settings.manage |
| GET | `/support-access` | staff: settings.manage |
| POST | `/support-access` | staff: settings.manage |
| POST | `/support-access/:id/approve` | staff: settings.manage |
| POST | `/support-access/:id/decline` | staff: settings.manage |
| POST | `/support-access/:id/end` | staff: settings.manage |
| GET | `/support-access/active` | staff |
| POST | `/support-access/session/leave` | staff |
| GET | `/tenant/android-app` | staff: settings.manage |
| PUT | `/tenant/android-app` | staff: settings.manage |
| GET | `/tenant/bank-accounts` | staff: settings.manage |
| POST | `/tenant/bank-accounts` | staff: settings.manage |
| DELETE | `/tenant/bank-accounts/:id` | staff: settings.manage |
| PUT | `/tenant/bank-accounts/:id` | staff: settings.manage |
| GET | `/tenant/branding` | staff, subscriber, reseller |
| GET | `/tenant/collection-accounts` | staff: settings.manage |
| POST | `/tenant/collection-accounts` | staff: settings.manage |
| PATCH | `/tenant/collection-accounts/:id` | staff: settings.manage |
| POST | `/tenant/collection-accounts/:id/register-c2b` | staff: settings.manage |
| POST | `/tenant/collection-accounts/:id/test` | staff: settings.manage |
| GET | `/tenant/config` | staff: settings.manage |
| PATCH | `/tenant/config` | staff: settings.manage |
| GET | `/tenant/domains` | staff: settings.manage |
| POST | `/tenant/domains` | staff: settings.manage |
| DELETE | `/tenant/domains/:id` | staff: settings.manage |
| POST | `/tenant/domains/:id/verify` | staff: settings.manage |
| POST | `/tenant/logo` | staff: settings.manage |
| GET | `/tenant/service-policies` | staff: settings.manage |
| PUT | `/tenant/service-policies` | staff: settings.manage |
| POST | `/tenant/service-policies/username-preview` | staff: settings.manage |
| GET | `/tickets` | staff: tickets.view |
| POST | `/tickets` | staff, subscriber |
| GET | `/tickets/:id` | staff, subscriber |
| PATCH | `/tickets/:id` | staff: tickets.respond |
| POST | `/tickets/:id/assign` | staff: tickets.respond |
| POST | `/tickets/:id/comments` | staff, subscriber |
| POST | `/tickets/bulk-resolve` | staff: tickets.resolve |
| GET | `/tickets/categories` | staff, subscriber |
| POST | `/tickets/categories` | staff: settings.manage |
| DELETE | `/tickets/categories/:id` | staff: settings.manage |
| PATCH | `/tickets/categories/:id` | staff: settings.manage |
| GET | `/tickets/kpis` | staff: tickets.view |
| GET | `/vouchers` | staff: vouchers.view |
| POST | `/vouchers` | staff: vouchers.manage |
| DELETE | `/vouchers/:id` | staff: vouchers.manage |
| PATCH | `/vouchers/:id` | staff: vouchers.manage |
| POST | `/vouchers/:id/toggle` | staff: vouchers.manage |
| GET | `/vouchers/kpis` | staff: vouchers.view |
| GET | `/vouchers/redemptions` | staff: vouchers.view |
| POST | `/webhooks/lnm/c2b/:token/confirm` | public |
| POST | `/webhooks/lnm/c2b/:token/validate` | public |
| POST | `/webhooks/lnm/platform/stk/:token` | public |
| POST | `/webhooks/lnm/stk/:token` | public |
| POST | `/webhooks/paystack-platform` | public |
| POST | `/webhooks/paystack/:token` | public |
| GET | `/webhooks/sms/:token/dlr` | public |
| POST | `/webhooks/sms/:token/dlr` | public |
| GET | `/webhooks/sms/:token/inbound` | public |
| POST | `/webhooks/sms/:token/inbound` | public |
| POST | `/webhooks/sms/platform/:token` | public |
| GET | `/webhooks/whatsapp` | public |
| POST | `/webhooks/whatsapp` | public |
| GET | `/whats-new` | staff, platform_owner |
| PUT | `/whats-new/digest` | staff: settings.manage |
| POST | `/whats-new/seen` | staff, platform_owner |
| DELETE | `/whatsapp` | staff: assistant.manage |
| GET | `/whatsapp` | staff: assistant.manage or inbox.view |
| POST | `/whatsapp/connect` | staff: assistant.manage |
