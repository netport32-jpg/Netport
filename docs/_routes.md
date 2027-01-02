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
| GET | `/alerts/:token` | public |
| POST | `/alerts/:token` | public |
| GET | `/analytics/admin` | staff: analytics.view |
| GET | `/analytics/agents` | staff: resellers.view or analytics.view |
| GET | `/analytics/business` | staff: analytics.view |
| POST | `/analytics/insights` | staff: analytics.view |
| GET | `/analytics/team` | staff: analytics.view |
| GET | `/approvals` | staff: customers.extend or payments.approve |
| POST | `/approvals/:id/approve` | staff: customers.extend or payments.approve |
| POST | `/approvals/:id/cancel` | staff: customers.extend or payments.approve |
| POST | `/approvals/:id/reject` | staff: customers.extend or payments.approve |
| GET | `/approvals/credit-limit` | staff: payments.approve |
| PUT | `/approvals/credit-limit` | staff: payments.approve |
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
| GET | `/auth/activity` | staff, platform_owner |
| POST | `/auth/activity` | staff, platform_owner |
| GET | `/auth/captcha` | public |
| POST | `/auth/email/resend` | public |
| POST | `/auth/email/verify` | public |
| GET | `/auth/google/account` | staff |
| GET | `/auth/google/callback` | public |
| GET | `/auth/google/config` | public |
| POST | `/auth/google/connect` | staff |
| POST | `/auth/google/connect/finish` | staff |
| POST | `/auth/google/disconnect` | staff |
| POST | `/auth/google/finish` | public |
| GET | `/auth/google/go` | public |
| POST | `/auth/google/start` | public |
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
| GET | `/compensation/customers/:customerId` | staff: customers.search |
| GET | `/compensation/policy` | staff: compensation.manage or compensation.approve |
| PUT | `/compensation/policy` | staff: settings.rules |
| POST | `/compensation/preview` | staff: compensation.manage |
| GET | `/compliance/export.csv` | staff: compliance.export |
| GET | `/compliance/report` | staff: compliance.export |
| GET | `/connection-requests` | staff: requests.manage or customers.view |
| POST | `/connection-requests` | staff: requests.manage |
| GET | `/connection-requests/:id` | staff: requests.manage or customers.view |
| PATCH | `/connection-requests/:id` | staff: requests.manage |
| POST | `/connection-requests/:id/book` | staff: requests.manage + jobs.manage |
| POST | `/connection-requests/:id/cancel` | staff: requests.manage |
| POST | `/connection-requests/:id/contacted` | staff: requests.manage |
| POST | `/connection-requests/:id/no-coverage` | staff: requests.manage |
| POST | `/connection-requests/:id/reopen` | staff: requests.manage |
| POST | `/connection-requests/:id/send-prompt` | staff: requests.manage |
| GET | `/connection-requests/settings` | staff: settings.rules |
| PUT | `/connection-requests/settings` | staff: settings.rules |
| GET | `/connection-requests/summary` | staff: requests.manage or customers.view |
| GET | `/custom-fields` | staff: customers.search |
| POST | `/custom-fields` | staff: settings.rules |
| PATCH | `/custom-fields/:id` | staff: settings.rules |
| POST | `/custom-fields/:id/archive` | staff: settings.rules |
| GET | `/customer-changes` | staff: customers.bulk |
| POST | `/customer-changes` | staff: customers.bulk |
| GET | `/customer-changes/:id` | staff: customers.bulk |
| POST | `/customer-changes/:id/approve` | staff: customers.bulk |
| POST | `/customer-changes/:id/cancel` | staff: customers.bulk |
| POST | `/customer-changes/:id/reject` | staff: customers.bulk |
| POST | `/customer-changes/:id/undo` | staff: customers.bulk |
| POST | `/customer-changes/preview` | staff: customers.bulk |
| GET | `/customers` | staff: customers.view |
| POST | `/customers` | staff: customers.edit |
| GET | `/customers/:customerId/catalog` | staff: plans.view + customers.search |
| DELETE | `/customers/:customerId/router` | staff: network.manage |
| GET | `/customers/:customerId/router` | staff: network.view |
| PUT | `/customers/:customerId/router` | staff: network.manage |
| POST | `/customers/:customerId/router/reboot` | staff: network.manage |
| POST | `/customers/:customerId/router/wifi-password` | staff: network.manage |
| GET | `/customers/:customerId/service-accounts` | staff: network.view |
| DELETE | `/customers/:id` | staff: customers.edit |
| GET | `/customers/:id` | staff: customers.search |
| PATCH | `/customers/:id` | staff: customers.edit |
| GET | `/customers/:id/connection-check` | staff: customers.search |
| POST | `/customers/:id/credit` | staff: customers.edit + payments.approve |
| GET | `/customers/:id/devices` | staff: customers.search |
| DELETE | `/customers/:id/devices/:deviceId` | staff: customers.edit |
| GET | `/customers/:id/email-status` | staff: customers.search |
| POST | `/customers/:id/extend` | staff: customers.extend |
| PUT | `/customers/:id/kyc` | staff: customers.edit |
| GET | `/customers/:id/kyc/number` | staff: customers.edit |
| POST | `/customers/:id/kyc/verify` | staff: customers.edit |
| GET | `/customers/:id/legal-hold` | staff: settings.rules |
| POST | `/customers/:id/legal-hold` | staff: settings.rules |
| POST | `/customers/:id/legal-hold/release` | staff: settings.rules |
| DELETE | `/customers/:id/location` | staff: customers.edit or network.manage |
| PUT | `/customers/:id/location` | staff: customers.edit or network.manage |
| POST | `/customers/:id/location-request` | staff: customers.edit or tickets.respond or jobs.manage or jobs.work or network.manage |
| PUT | `/customers/:id/map-node` | staff: customers.edit or network.manage |
| GET | `/customers/:id/marketing-consent` | staff: customers.search |
| PUT | `/customers/:id/marketing-consent` | staff: customers.edit |
| POST | `/customers/:id/pause` | staff: customers.suspend |
| DELETE | `/customers/:id/plan-change` | staff: customers.edit |
| GET | `/customers/:id/plan-change/quote` | staff: customers.search |
| GET | `/customers/:id/plan-changes` | staff: customers.search |
| GET | `/customers/:id/plan-overrides` | staff: customers.search + plans.view |
| PUT | `/customers/:id/plan-overrides` | staff: customers.edit + plans.manage |
| POST | `/customers/:id/portal-password` | staff: customers.edit |
| POST | `/customers/:id/resume` | staff: customers.suspend |
| GET | `/customers/:id/sessions` | staff: customers.search + network.view |
| POST | `/customers/:id/sessions/:sessionId/kick` | staff: network.manage |
| GET | `/customers/:id/statement` | staff: customers.search |
| PATCH | `/customers/:id/status` | staff: customers.suspend |
| POST | `/customers/:id/subscription` | staff: customers.edit |
| GET | `/customers/:id/timeline` | staff: customers.search |
| GET | `/customers/:id/usage` | staff: customers.search |
| GET | `/customers/:id/usage/sessions` | staff: customers.search |
| GET | `/customers/areas` | staff: customers.view |
| GET | `/dashboard/paid-not-online` | staff: customers.view |
| POST | `/dashboard/renewals/remind` | staff: customers.view + broadcasts.send |
| GET | `/dashboard/renewals/remind-estimate` | staff: customers.view + broadcasts.send |
| GET | `/dashboard/today` | staff: overview.view or customers.search or payments.view or network.view |
| GET | `/developers/catalog` | staff: developers.manage |
| POST | `/developers/deliveries/:id/redeliver` | staff: developers.manage |
| GET | `/developers/keys` | staff: developers.manage |
| POST | `/developers/keys` | staff: developers.manage |
| DELETE | `/developers/keys/:id` | staff: developers.manage |
| GET | `/developers/webhooks` | staff: developers.manage |
| POST | `/developers/webhooks` | staff: developers.manage |
| DELETE | `/developers/webhooks/:id` | staff: developers.manage |
| PATCH | `/developers/webhooks/:id` | staff: developers.manage |
| GET | `/developers/webhooks/:id/deliveries` | staff: developers.manage |
| POST | `/developers/webhooks/:id/rotate-secret` | staff: developers.manage |
| POST | `/developers/webhooks/:id/test` | staff: developers.manage |
| GET | `/entitlements` | staff |
| GET | `/feedback/kpis` | staff: feedback.view |
| GET | `/feedback/requests` | staff: feedback.view |
| POST | `/feedback/requests` | staff: feedback.request |
| POST | `/feedback/requests/reminders` | staff: feedback.request |
| GET | `/feedback/responses` | staff: feedback.view |
| GET | `/finance/documents` | staff: finance.view |
| POST | `/finance/documents` | staff: invoices.manage |
| DELETE | `/finance/documents/:id` | staff: invoices.manage |
| GET | `/finance/documents/:id` | staff: finance.view |
| PATCH | `/finance/documents/:id` | staff: invoices.manage |
| POST | `/finance/documents/:id/convert` | staff: invoices.manage |
| POST | `/finance/documents/:id/status` | staff: invoices.manage |
| GET | `/finance/expenses` | staff: finance.view |
| POST | `/finance/expenses` | staff: expenses.manage |
| DELETE | `/finance/expenses/:id` | staff: expenses.manage |
| PATCH | `/finance/expenses/:id` | staff: expenses.manage |
| GET | `/finance/payment-duplicates` | staff: finance.view |
| GET | `/finance/tax` | staff: finance.view |
| PUT | `/finance/tax` | staff: settings.payments |
| GET | `/finance/vat-summary` | staff: finance.view |
| GET | `/health` | public |
| GET | `/house-moves` | staff: requests.manage or customers.view |
| GET | `/house-moves/:id` | staff: requests.manage or customers.view |
| POST | `/house-moves/:id/book` | staff: requests.manage + jobs.manage |
| POST | `/house-moves/:id/cancel` | staff: requests.manage |
| POST | `/house-moves/:id/not-covered` | staff: requests.manage |
| POST | `/house-moves/:id/offer` | staff: requests.manage |
| POST | `/house-moves/:id/pause` | staff: requests.manage + customers.suspend |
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
| PUT | `/incidents/settings` | staff: settings.rules |
| GET | `/ip-pools` | staff: network.view |
| POST | `/ip-pools` | staff: network.manage |
| DELETE | `/ip-pools/:id` | staff: network.manage |
| GET | `/ip-pools/:id` | staff: network.view |
| PUT | `/ip-pools/:id` | staff: network.manage |
| POST | `/ip-pools/assign` | staff: network.manage |
| GET | `/jobs` | staff: jobs.view or jobs.work |
| POST | `/jobs` | staff: jobs.manage |
| GET | `/jobs/:id` | staff: jobs.view or jobs.work |
| PATCH | `/jobs/:id` | staff: jobs.manage |
| PUT | `/jobs/:id/checklist/:itemId` | staff: jobs.work or jobs.manage |
| POST | `/jobs/:id/complete` | staff: jobs.work or jobs.manage |
| POST | `/jobs/:id/confirm-code` | staff: jobs.work or jobs.manage |
| PUT | `/jobs/:id/materials` | staff: jobs.work or jobs.manage |
| POST | `/jobs/:id/missed` | staff: jobs.work or jobs.manage |
| POST | `/jobs/:id/notes` | staff: jobs.work or jobs.manage |
| POST | `/jobs/:id/photos` | staff: jobs.work or jobs.manage |
| GET | `/jobs/:id/photos/:index` | staff: jobs.view or jobs.work |
| POST | `/jobs/:id/status` | staff: jobs.work or jobs.manage |
| POST | `/jobs/:id/time-request` | staff: jobs.manage |
| GET | `/jobs/calendar` | staff: jobs.view or jobs.work or jobs.manage |
| GET | `/live/nav-counts` | staff |
| GET | `/live/stream` | staff |
| GET | `/me` | subscriber |
| PATCH | `/me` | subscriber |
| GET | `/me/assistant` | subscriber |
| POST | `/me/assistant/messages` | subscriber |
| GET | `/me/campaigns` | subscriber |
| POST | `/me/campaigns/:id/track` | subscriber |
| GET | `/me/connection-check` | subscriber |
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
| POST | `/me/jobs/:id/time-request` | subscriber |
| POST | `/me/location` | subscriber |
| GET | `/me/move` | subscriber |
| POST | `/me/move` | subscriber |
| POST | `/me/move/:id/accept` | subscriber |
| POST | `/me/move/:id/cancel` | subscriber |
| GET | `/me/notifications` | subscriber |
| POST | `/me/notifications/:id/read` | subscriber |
| DELETE | `/me/notifications/push` | subscriber |
| POST | `/me/notifications/push` | subscriber |
| GET | `/me/notifications/push-key` | public |
| POST | `/me/notifications/read-all` | subscriber |
| GET | `/me/payment-instructions` | subscriber |
| GET | `/me/payments` | subscriber |
| GET | `/me/payments/:id/receipt.pdf` | subscriber |
| GET | `/me/payments/:id/steps` | subscriber |
| POST | `/me/payments/claim` | subscriber |
| POST | `/me/plan-change/cancel` | subscriber |
| GET | `/me/plan-change/quote` | subscriber |
| GET | `/me/referrals` | subscriber |
| GET | `/me/referrals/code` | subscriber |
| GET | `/me/referrals/rewards` | subscriber |
| GET | `/me/router` | subscriber |
| GET | `/me/router/commands/:id` | subscriber |
| POST | `/me/router/reboot` | subscriber |
| POST | `/me/router/wifi-password` | subscriber |
| GET | `/me/sessions` | subscriber |
| GET | `/me/sessions/live` | subscriber |
| GET | `/me/staff/:code` | subscriber |
| GET | `/me/staff/recent` | subscriber |
| GET | `/me/staff/search` | subscriber |
| GET | `/me/statement` | subscriber |
| GET | `/me/subscription` | subscriber |
| PATCH | `/me/subscription` | subscriber |
| POST | `/me/subscription/pause` | subscriber |
| POST | `/me/subscription/resume` | subscriber |
| GET | `/me/tax` | subscriber |
| PUT | `/me/tax/pin` | subscriber |
| GET | `/me/terms` | subscriber |
| POST | `/me/terms/accept` | subscriber |
| GET | `/me/tickets` | subscriber |
| GET | `/me/usage` | subscriber |
| GET | `/me/vouchers` | subscriber |
| POST | `/me/vouchers/quote` | subscriber |
| GET | `/message-templates` | staff: broadcasts.send or templates.manage |
| POST | `/message-templates` | staff: templates.manage |
| DELETE | `/message-templates/:id` | staff: templates.manage |
| PATCH | `/message-templates/:id` | staff: templates.manage |
| GET | `/message-templates/meta` | staff: broadcasts.send or templates.manage |
| POST | `/message-templates/preview` | staff: templates.manage or campaigns.manage or broadcasts.send |
| GET | `/messaging/credits` | staff: messages.wallet or billing.manage |
| POST | `/messaging/credits/estimate` | staff: broadcasts.send |
| GET | `/messaging/credits/ledger` | staff: messages.wallet or billing.manage |
| GET | `/messaging/delivery-logs` | staff: messages.view |
| GET | `/messaging/delivery-logs/export.csv` | staff: messages.view |
| POST | `/messaging/resend` | staff: messages.resend |
| POST | `/messaging/resend/preview` | staff: messages.resend |
| GET | `/messaging/settings` | staff: messages.gateways or settings.messages |
| PATCH | `/messaging/settings` | staff: messages.gateways or settings.messages |
| GET | `/messaging/warnings` | staff: messages.wallet |
| PATCH | `/messaging/warnings` | staff: messages.wallet |
| GET | `/netport-feedback` | staff |
| POST | `/netport-feedback` | staff |
| GET | `/network/commands` | staff: network.view |
| GET | `/network/commands/:id` | staff: network.view |
| GET | `/network/discoveries` | staff: network.view |
| POST | `/network/discoveries` | staff: network.manage + settings.rules |
| GET | `/network/discoveries/:id` | staff: network.view |
| POST | `/network/discoveries/:id/import` | staff: network.manage + customers.edit |
| GET | `/network/equipment` | staff: equipment.view |
| POST | `/network/equipment` | staff: equipment.manage |
| DELETE | `/network/equipment/:id` | staff: equipment.manage |
| PATCH | `/network/equipment/:id` | staff: equipment.manage |
| GET | `/network/equipment/collections` | staff: equipment.view |
| POST | `/network/equipment/collections/:id/close` | staff: equipment.manage |
| GET | `/network/equipment/collections/:id/history` | staff: equipment.view |
| POST | `/network/equipment/collections/:id/job` | staff: equipment.manage + jobs.manage |
| GET | `/network/map` | staff: network.view |
| POST | `/network/map/nodes` | staff: network.manage |
| DELETE | `/network/map/nodes/:id` | staff: network.manage |
| PATCH | `/network/map/nodes/:id` | staff: network.manage |
| POST | `/network/map/routes` | staff: network.manage |
| DELETE | `/network/map/routes/:id` | staff: network.manage |
| PATCH | `/network/map/routes/:id` | staff: network.manage |
| GET | `/network/nas` | staff: network.view |
| POST | `/network/nas` | staff: network.manage + settings.rules |
| DELETE | `/network/nas/:id` | staff: network.manage + settings.rules |
| PATCH | `/network/nas/:id` | staff: network.manage + settings.rules |
| GET | `/network/nas/:id/removal-check` | staff: network.manage |
| POST | `/network/nas/:id/test` | staff: network.manage |
| GET | `/network/outage-areas` | staff: network.view |
| GET | `/network/router-identity` | staff: network.view |
| GET | `/network/routers` | staff: network.view |
| POST | `/network/routers` | staff: network.manage + settings.rules |
| POST | `/network/routers/:id/block` | staff: network.manage + settings.rules |
| DELETE | `/network/routers/:id/new-keys` | staff: network.manage + settings.rules |
| POST | `/network/routers/:id/new-keys` | staff: network.manage + settings.rules |
| GET | `/network/routers/:id/onboarding` | staff: network.view |
| POST | `/network/routers/:id/onboarding-token` | staff: network.manage + settings.rules |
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
| GET | `/network/updates/safe-versions` | platform_owner |
| PUT | `/network/updates/safe-versions` | platform_owner |
| PUT | `/network/updates/settings` | staff: settings.rules |
| POST | `/onboarding/signup` | public |
| GET | `/onboarding/slug-availability` | public |
| GET | `/payments` | staff: payments.view |
| GET | `/payments/:id` | subscriber, staff |
| POST | `/payments/:id/approve` | staff: payments.approve |
| POST | `/payments/:id/dev-simulate` | subscriber, staff |
| POST | `/payments/:id/held` | staff: payments.approve |
| POST | `/payments/:id/move` | staff: payments.approve |
| GET | `/payments/:id/receipt.pdf` | staff: payments.view |
| POST | `/payments/:id/reject` | staff: payments.approve |
| POST | `/payments/:id/reversals` | staff: payments.refund |
| GET | `/payments/:id/steps` | staff: payments.view |
| POST | `/payments/checkout` | subscriber |
| GET | `/payments/collections` | staff: payments.view |
| GET | `/payments/export.csv` | staff: payments.view + payments.export |
| GET | `/payments/held` | staff: payments.view |
| POST | `/payments/initiate` | subscriber, staff |
| POST | `/payments/manual` | staff: payments.approve |
| GET | `/payments/missed` | staff: settings.payments |
| PUT | `/payments/missed/:id` | staff: settings.payments |
| POST | `/payments/missed/:id/check` | staff: settings.payments |
| GET | `/payments/reversals` | staff: payments.refund |
| POST | `/payments/reversals/:id/approve` | staff: payments.refund + payments.approve |
| POST | `/payments/reversals/:id/complete` | staff: payments.refund |
| POST | `/payments/reversals/:id/reject` | staff: payments.refund + payments.approve |
| GET | `/payments/routes` | staff: settings.payments |
| PUT | `/payments/routes` | staff: settings.payments |
| GET | `/payments/statements` | staff: payments.import |
| GET | `/payments/statements/:id` | staff: payments.import |
| GET | `/payments/statements/:id/differences` | staff: payments.import |
| GET | `/payments/statements/:id/lines` | staff: payments.import |
| POST | `/payments/statements/:id/undo` | staff: payments.import + payments.refund |
| POST | `/payments/statements/:id/undo/approve` | staff: payments.import + payments.refund + payments.approve |
| POST | `/payments/statements/:id/undo/reject` | staff: payments.import + payments.refund + payments.approve |
| POST | `/payments/statements/import` | staff: payments.import |
| POST | `/payments/statements/preview` | staff: payments.import |
| GET | `/payments/suspense` | staff: payments.view |
| GET | `/permissions` | staff: roles.manage |
| GET | `/plans` | staff, subscriber |
| POST | `/plans` | staff: plans.manage |
| DELETE | `/plans/:id` | staff: plans.manage |
| PATCH | `/plans/:id` | staff: plans.manage |
| GET | `/plans/:id/allowlist` | staff: plans.view |
| PUT | `/plans/:id/allowlist` | staff: plans.manage |
| GET | `/platform/assistant/switch` | platform_owner |
| POST | `/platform/assistant/switch/off` | platform_owner |
| POST | `/platform/assistant/switch/on` | platform_owner |
| POST | `/platform/assistant/tenants/:id/credit` | platform_owner |
| GET | `/platform/assistant/usage` | platform_owner |
| GET | `/platform/audit` | platform_owner |
| POST | `/platform/billing/approve` | platform_owner |
| POST | `/platform/billing/auto-suspend` | platform_owner |
| POST | `/platform/billing/dunning/run` | platform_owner |
| POST | `/platform/billing/generate-monthly` | platform_owner |
| POST | `/platform/billing/lifecycle/run` | platform_owner |
| GET | `/platform/business` | platform_owner |
| GET | `/platform/closing-requests` | platform_owner |
| POST | `/platform/closing-requests/:id/reopen` | platform_owner |
| GET | `/platform/dunning-rules` | platform_owner |
| PUT | `/platform/dunning-rules` | platform_owner |
| DELETE | `/platform/dunning-rules/:id` | platform_owner |
| POST | `/platform/email/unblock` | platform_owner |
| GET | `/platform/feedback` | platform_owner |
| PATCH | `/platform/feedback/:id` | platform_owner |
| GET | `/platform/health` | platform_owner |
| GET | `/platform/invoices` | platform_owner |
| POST | `/platform/invoices` | platform_owner |
| PATCH | `/platform/invoices/:id` | platform_owner |
| POST | `/platform/invoices/:id/mark-paid` | platform_owner |
| POST | `/platform/invoices/:id/void` | platform_owner |
| GET | `/platform/messaging/usage` | platform_owner |
| GET | `/platform/metrics` | platform_owner |
| GET | `/platform/money` | platform_owner |
| GET | `/platform/owners` | platform_owner |
| PATCH | `/platform/owners/:id` | platform_owner |
| POST | `/platform/owners/invite` | platform_owner |
| GET | `/platform/payments` | platform_owner |
| POST | `/platform/payments/:id/approve` | platform_owner |
| POST | `/platform/payments/:id/reject` | platform_owner |
| GET | `/platform/plans` | platform_owner |
| PATCH | `/platform/plans/:id` | platform_owner |
| GET | `/platform/receiving` | platform_owner |
| PUT | `/platform/receiving` | platform_owner |
| GET | `/platform/records/holds` | platform_owner |
| POST | `/platform/records/holds` | platform_owner |
| POST | `/platform/records/holds/:id/release` | platform_owner |
| GET | `/platform/records/notices` | platform_owner |
| POST | `/platform/records/notices` | platform_owner |
| GET | `/platform/records/rules` | platform_owner |
| PUT | `/platform/records/rules` | platform_owner |
| GET | `/platform/resale/profit` | platform_owner |
| GET | `/platform/resale/sms-providers` | platform_owner |
| POST | `/platform/resale/sms-providers` | platform_owner |
| DELETE | `/platform/resale/sms-providers/:id` | platform_owner |
| PUT | `/platform/resale/sms-providers/:id` | platform_owner |
| POST | `/platform/resale/sms-providers/:id/test` | platform_owner |
| GET | `/platform/resale/sms-stock` | platform_owner |
| PUT | `/platform/resale/sms-stock/:id/level` | platform_owner |
| POST | `/platform/resale/sms-stock/refresh` | platform_owner |
| GET | `/platform/router-identity` | platform_owner |
| PUT | `/platform/router-identity/hubs/:name` | platform_owner |
| POST | `/platform/router-identity/hubs/:name/confirm-removal` | platform_owner |
| PUT | `/platform/router-identity/isps/:tenantId` | platform_owner |
| GET | `/platform/security` | platform_owner |
| GET | `/platform/status-posts` | platform_owner |
| POST | `/platform/status-posts` | platform_owner |
| PATCH | `/platform/status-posts/:id` | platform_owner |
| GET | `/platform/support-access` | platform_owner |
| POST | `/platform/support-access` | platform_owner |
| POST | `/platform/support-access/:id/end` | platform_owner |
| POST | `/platform/support-access/:id/session` | platform_owner |
| POST | `/platform/support-access/incident` | platform_owner |
| GET | `/platform/tax` | platform_owner |
| PUT | `/platform/tax/isps/:id` | platform_owner |
| PUT | `/platform/tax/limit` | platform_owner |
| DELETE | `/platform/tax/own/connection` | platform_owner |
| PUT | `/platform/tax/own/connection` | platform_owner |
| GET | `/platform/tax/own/days` | platform_owner |
| PUT | `/platform/tax/own/details` | platform_owner |
| GET | `/platform/tax/own/documents` | platform_owner |
| GET | `/platform/tax/own/documents.csv` | platform_owner |
| GET | `/platform/tax/own/documents/:id` | platform_owner |
| POST | `/platform/tax/own/documents/:id/by-hand` | platform_owner |
| POST | `/platform/tax/own/documents/:id/retry` | platform_owner |
| GET | `/platform/tax/own/lines` | platform_owner |
| PUT | `/platform/tax/own/lines` | platform_owner |
| PUT | `/platform/tax/own/mode` | platform_owner |
| PUT | `/platform/tax/own/steps` | platform_owner |
| POST | `/platform/tax/own/test` | platform_owner |
| PUT | `/platform/tax/pause` | platform_owner |
| POST | `/platform/tax/practice` | platform_owner |
| PUT | `/platform/tax/proofs` | platform_owner |
| POST | `/platform/tax/sellers/:id/approve-first` | platform_owner |
| PUT | `/platform/tax/stage` | platform_owner |
| GET | `/platform/tenants` | platform_owner |
| POST | `/platform/tenants` | platform_owner |
| DELETE | `/platform/tenants/:id` | platform_owner |
| GET | `/platform/tenants/:id` | platform_owner |
| PATCH | `/platform/tenants/:id` | platform_owner |
| POST | `/platform/tenants/:id/allow-second-isp` | platform_owner |
| POST | `/platform/tenants/:id/billing-override` | platform_owner |
| POST | `/platform/tenants/:id/cancel-purge` | platform_owner |
| POST | `/platform/tenants/:id/demo` | platform_owner |
| POST | `/platform/tenants/:id/demo/approve` | platform_owner |
| POST | `/platform/tenants/:id/demo/end` | platform_owner |
| PUT | `/platform/tenants/:id/demo/numbers` | platform_owner |
| POST | `/platform/tenants/:id/demo/refuse` | platform_owner |
| GET | `/platform/tenants/:id/diagnostics` | platform_owner |
| PUT | `/platform/tenants/:id/entitlements` | platform_owner |
| GET | `/platform/tenants/:id/export.zip` | platform_owner |
| POST | `/platform/tenants/:id/extend-grace` | platform_owner |
| GET | `/platform/tenants/:id/messaging` | platform_owner |
| POST | `/platform/tenants/:id/messaging/credit` | platform_owner |
| POST | `/platform/tenants/:id/messaging/debit` | platform_owner |
| PATCH | `/platform/tenants/:id/messaging/pricing` | platform_owner |
| POST | `/platform/tenants/:id/plan` | platform_owner |
| GET | `/platform/tenants/:id/problems` | platform_owner |
| POST | `/platform/tenants/:id/reactivate` | platform_owner |
| POST | `/platform/tenants/:id/restore` | platform_owner |
| POST | `/platform/tenants/:id/suspend` | platform_owner |
| GET | `/platform/tenants/:id/usage` | platform_owner |
| GET | `/platform/tenants/:id/users` | platform_owner |
| GET | `/platform/tenants/export.csv` | platform_owner |
| GET | `/portal-themes` | staff: portal.manage |
| POST | `/portal-themes` | staff: portal.manage |
| DELETE | `/portal-themes/:id` | staff: portal.manage |
| PATCH | `/portal-themes/:id` | staff: portal.manage |
| POST | `/portal-themes/:id/default` | staff: portal.manage |
| PUT | `/portal-themes/assignments` | staff: portal.manage |
| POST | `/portal/:nasId/claim` | public |
| POST | `/portal/:nasId/claim/verify` | public |
| GET | `/portal/:nasId/config` | public |
| POST | `/portal/:nasId/connect` | public |
| POST | `/portal/:nasId/purchase` | public |
| POST | `/portal/:nasId/voucher` | public |
| POST | `/portal/session/remove-device` | public |
| POST | `/portal/session/status` | public |
| POST | `/public/checkout/:id/verify` | public |
| GET | `/public/connect` | public |
| POST | `/public/connect` | public |
| GET | `/public/connect/:token` | public |
| POST | `/public/connect/:token/checkout` | public |
| POST | `/public/connect/:token/login-link` | public |
| POST | `/public/connect/:token/pay` | public |
| GET | `/public/embed/:file` | public |
| GET | `/public/embed/:slug/config` | public |
| GET | `/public/legal` | public |
| GET | `/public/manifest/:file` | public |
| GET | `/public/plans` | public |
| GET | `/public/pricing` | public |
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
| POST | `/radius/accounting/batch` | public |
| POST | `/radius/authorize` | public |
| GET | `/radius/client` | public |
| GET | `/radius/peers` | public |
| GET | `/ready` | public |
| GET | `/referrals` | staff: referrals.view |
| GET | `/referrals/kpis` | staff: referrals.view |
| GET | `/referrals/program` | staff, subscriber |
| PUT | `/referrals/program` | staff: referrals.manage |
| GET | `/reminders/planned` | staff: settings.messages |
| GET | `/reminders/settings` | staff: settings.messages |
| PUT | `/reminders/settings` | staff: settings.messages |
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
| GET | `/saas-billing` | staff: billing.manage |
| POST | `/saas-billing/ai-credits/checkout` | staff: billing.manage |
| POST | `/saas-billing/ai-credits/claim` | staff: billing.manage |
| GET | `/saas-billing/ai-credits/quote` | staff: billing.manage |
| POST | `/saas-billing/ai-credits/stk` | staff: billing.manage |
| POST | `/saas-billing/checkout/:reference/confirm` | staff: billing.manage or messages.wallet |
| GET | `/saas-billing/closing` | staff |
| POST | `/saas-billing/closing` | staff |
| POST | `/saas-billing/closing/cancel` | staff |
| POST | `/saas-billing/invoices/:id/checkout` | staff: billing.manage |
| POST | `/saas-billing/invoices/:id/claim` | staff: billing.manage |
| POST | `/saas-billing/invoices/:id/stk` | staff: billing.manage |
| GET | `/saas-billing/notice` | staff: billing.manage |
| GET | `/saas-billing/payments` | staff: billing.manage |
| GET | `/saas-billing/payments/:id` | staff: billing.manage or messages.wallet |
| POST | `/saas-billing/payments/:id/claim` | staff: billing.manage or messages.wallet |
| POST | `/saas-billing/plan` | staff: billing.manage |
| POST | `/saas-billing/prepay/checkout` | staff: billing.manage |
| POST | `/saas-billing/prepay/claim` | staff: billing.manage |
| POST | `/saas-billing/prepay/stk` | staff: billing.manage |
| GET | `/saas-billing/receiving` | staff: billing.manage |
| GET | `/saas-billing/sms-credits` | staff: billing.manage or messages.wallet |
| POST | `/saas-billing/sms-credits/checkout` | staff: billing.manage or messages.wallet |
| POST | `/saas-billing/sms-credits/claim` | staff: billing.manage or messages.wallet |
| POST | `/saas-billing/sms-credits/estimate` | staff: billing.manage or messages.wallet |
| POST | `/saas-billing/sms-credits/stk` | staff: billing.manage or messages.wallet |
| GET | `/search` | staff: customers.search |
| POST | `/service-accounts/:id/password` | staff: network.manage |
| POST | `/service-accounts/:id/reveal` | staff: customers.search + credentials.reveal |
| GET | `/sms-gateways` | staff: messages.gateways or settings.messages |
| POST | `/sms-gateways` | staff: messages.gateways or settings.messages |
| DELETE | `/sms-gateways/:id` | staff: messages.gateways or settings.messages |
| PATCH | `/sms-gateways/:id` | staff: messages.gateways or settings.messages |
| PUT | `/sms-gateways/:id/connection` | staff: messages.gateways or settings.messages |
| POST | `/sms-gateways/:id/test` | staff: messages.gateways or settings.messages |
| GET | `/sms-gateways/inbound` | staff: messages.gateways or settings.messages |
| GET | `/sms-gateways/presets` | staff: messages.gateways or settings.messages |
| POST | `/sms-gateways/preview` | staff: messages.gateways or settings.messages |
| GET | `/staff` | staff: staff.view |
| PATCH | `/staff/:id` | staff: staff.manage |
| POST | `/staff/:id/grant-access` | staff: staff.manage |
| POST | `/staff/:id/mfa/reset` | staff: staff.manage |
| POST | `/staff/:id/resend-invite` | staff: staff.manage |
| GET | `/staff/:id/sessions` | staff: staff.manage |
| POST | `/staff/:id/sessions/revoke` | staff: staff.manage |
| POST | `/staff/:id/status` | staff: staff.manage |
| POST | `/staff/invite` | staff: staff.manage |
| GET | `/status-page/settings` | staff: settings.app |
| PUT | `/status-page/settings` | staff: settings.app |
| GET | `/support-access` | staff: settings.rules |
| POST | `/support-access` | staff: settings.rules |
| POST | `/support-access/:id/approve` | staff: settings.rules |
| POST | `/support-access/:id/decline` | staff: settings.rules |
| POST | `/support-access/:id/end` | staff: settings.rules |
| GET | `/support-access/active` | staff |
| POST | `/support-access/session/leave` | staff |
| GET | `/tax` | staff: tax.view |
| DELETE | `/tax/connection` | staff: tax.manage |
| PUT | `/tax/connection` | staff: tax.manage |
| GET | `/tax/customers/:id` | staff: tax.view |
| PUT | `/tax/customers/:id/pin` | staff: tax.manage |
| GET | `/tax/days` | staff: tax.view |
| PUT | `/tax/details` | staff: tax.manage |
| GET | `/tax/documents` | staff: tax.view |
| GET | `/tax/documents.csv` | staff: tax.view |
| GET | `/tax/documents/:id` | staff: tax.view |
| POST | `/tax/documents/:id/by-hand` | staff: tax.manage |
| POST | `/tax/documents/:id/retry` | staff: tax.manage |
| GET | `/tax/from-netport` | staff: billing.manage |
| GET | `/tax/lines` | staff: tax.view |
| PUT | `/tax/lines` | staff: tax.manage |
| PUT | `/tax/mode` | staff: tax.manage |
| PUT | `/tax/steps` | staff: tax.manage |
| POST | `/tax/test` | staff: tax.manage |
| GET | `/tenant/android-app` | staff: settings.app |
| PUT | `/tenant/android-app` | staff: settings.app |
| GET | `/tenant/bank-accounts` | staff: settings.payments |
| POST | `/tenant/bank-accounts` | staff: settings.payments |
| DELETE | `/tenant/bank-accounts/:id` | staff: settings.payments |
| PUT | `/tenant/bank-accounts/:id` | staff: settings.payments |
| GET | `/tenant/branding` | staff, subscriber, reseller |
| GET | `/tenant/collection-accounts` | staff: settings.payments |
| POST | `/tenant/collection-accounts` | staff: settings.payments |
| PATCH | `/tenant/collection-accounts/:id` | staff: settings.payments |
| POST | `/tenant/collection-accounts/:id/register-c2b` | staff: settings.payments |
| POST | `/tenant/collection-accounts/:id/test` | staff: settings.payments |
| GET | `/tenant/config` | staff: settings.brand or settings.payments or settings.app or settings.messages or settings.rules |
| PATCH | `/tenant/config` | staff: settings.brand or settings.payments or settings.app or settings.messages or settings.rules |
| GET | `/tenant/domains` | staff: settings.app |
| POST | `/tenant/domains` | staff: settings.app |
| DELETE | `/tenant/domains/:id` | staff: settings.app |
| POST | `/tenant/domains/:id/verify` | staff: settings.app |
| GET | `/tenant/legal` | staff: settings.app |
| PUT | `/tenant/legal` | staff: settings.app |
| POST | `/tenant/logo` | staff: settings.brand |
| GET | `/tenant/pay-methods` | staff: settings.payments |
| POST | `/tenant/pay-methods` | staff: settings.payments |
| DELETE | `/tenant/pay-methods/:id` | staff: settings.payments |
| PUT | `/tenant/pay-methods/:id` | staff: settings.payments |
| GET | `/tenant/pay-methods/shown` | staff: settings.payments |
| GET | `/tenant/payment-gateways` | staff: settings.payments |
| DELETE | `/tenant/payment-gateways/:provider` | staff: settings.payments |
| PATCH | `/tenant/payment-gateways/:provider` | staff: settings.payments |
| PUT | `/tenant/payment-gateways/:provider` | staff: settings.payments |
| POST | `/tenant/payment-gateways/:provider/test` | staff: settings.payments |
| PATCH | `/tenant/payment-gateways/paystack/prompt` | staff: settings.payments |
| GET | `/tenant/service-policies` | staff: settings.rules |
| PUT | `/tenant/service-policies` | staff: settings.rules |
| POST | `/tenant/service-policies/username-preview` | staff: settings.rules |
| GET | `/tickets` | staff: tickets.view |
| POST | `/tickets` | staff, subscriber |
| GET | `/tickets/:id` | staff, subscriber |
| PATCH | `/tickets/:id` | staff: tickets.respond |
| POST | `/tickets/:id/assign` | staff: tickets.respond |
| POST | `/tickets/:id/comments` | staff, subscriber |
| POST | `/tickets/bulk-resolve` | staff: tickets.resolve |
| GET | `/tickets/categories` | staff, subscriber |
| POST | `/tickets/categories` | staff: settings.rules |
| DELETE | `/tickets/categories/:id` | staff: settings.rules |
| PATCH | `/tickets/categories/:id` | staff: settings.rules |
| GET | `/tickets/kpis` | staff: tickets.view |
| GET | `/v1/customers` | public |
| POST | `/v1/customers` | public |
| GET | `/v1/customers/:id` | public |
| PATCH | `/v1/customers/:id` | public |
| GET | `/v1/invoices` | public |
| GET | `/v1/me` | public |
| GET | `/v1/payments` | public |
| POST | `/v1/payments` | public |
| GET | `/v1/plans` | public |
| GET | `/v1/tickets` | public |
| POST | `/v1/tickets` | public |
| GET | `/vouchers` | staff: vouchers.view |
| POST | `/vouchers` | staff: vouchers.manage |
| DELETE | `/vouchers/:id` | staff: vouchers.manage |
| PATCH | `/vouchers/:id` | staff: vouchers.manage |
| POST | `/vouchers/:id/toggle` | staff: vouchers.manage |
| GET | `/vouchers/kpis` | staff: vouchers.view |
| GET | `/vouchers/redemptions` | staff: vouchers.view |
| GET | `/webhooks/gateways/:token` | public |
| POST | `/webhooks/gateways/:token` | public |
| POST | `/webhooks/lnm/c2b/:token/confirm` | public |
| POST | `/webhooks/lnm/c2b/:token/validate` | public |
| POST | `/webhooks/lnm/platform/stk/:token` | public |
| POST | `/webhooks/lnm/stk/:token` | public |
| POST | `/webhooks/paystack-platform` | public |
| POST | `/webhooks/paystack/:token` | public |
| POST | `/webhooks/resend` | public |
| GET | `/webhooks/sms/:token/dlr` | public |
| POST | `/webhooks/sms/:token/dlr` | public |
| GET | `/webhooks/sms/:token/inbound` | public |
| POST | `/webhooks/sms/:token/inbound` | public |
| POST | `/webhooks/sms/platform/:token` | public |
| POST | `/webhooks/sms/platform/:token/dlr` | public |
| POST | `/webhooks/tax/:token` | public |
| GET | `/webhooks/whatsapp` | public |
| POST | `/webhooks/whatsapp` | public |
| POST | `/webhooks/whatsapp/d360/:token` | public |
| POST | `/webhooks/whatsapp/twilio/:token` | public |
| GET | `/whats-new` | staff, platform_owner |
| PUT | `/whats-new/digest` | staff: settings.rules |
| POST | `/whats-new/seen` | staff, platform_owner |
| DELETE | `/whatsapp` | staff: assistant.manage |
| GET | `/whatsapp` | staff: assistant.manage or inbox.view |
| POST | `/whatsapp/connect` | staff: assistant.manage |
| POST | `/whatsapp/connect-provider` | staff: assistant.manage |
| GET | `/whatsapp/templates` | staff: templates.manage or broadcasts.send |
| PUT | `/whatsapp/templates` | staff: templates.manage |
| DELETE | `/whatsapp/templates/:id` | staff: templates.manage |
| POST | `/whatsapp/templates/:id/submit` | staff: templates.manage |
| POST | `/whatsapp/templates/:id/twilio-sid` | staff: templates.manage |
| POST | `/whatsapp/templates/refresh` | staff: templates.manage |
| PUT | `/whatsapp/templates/whatsapp-first` | staff: templates.manage |
| GET | `/workspace/deleted` | staff: customers.edit or plans.manage or vouchers.manage or campaigns.manage |
| POST | `/workspace/deleted/:kind/:id/restore` | staff: customers.edit or plans.manage or vouchers.manage or campaigns.manage |
| GET | `/workspace/export.zip` | staff |
| GET | `/workspace/nav-pins` | staff |
| PUT | `/workspace/nav-pins` | staff |
