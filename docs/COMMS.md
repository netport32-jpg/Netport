# NetPort communications (pilot)

How NetPort sends SMS, email, in-app notices, and conditional offers for ISP tenants.

## Channel model (v1 hybrid)

| Channel | Who owns it | Pilot behaviour |
| --- | --- | --- |
| **SMS** | **Platform Africa's Talking** (default) | Metered per tenant / segment; optional branded `sms_sender_id`. BYO AT key is Advanced-only (collapsed in Settings) — prefer platform for pilot simplicity |
| **Email** | **Platform SMTP only** (not Africa’s Talking) | `EMAIL_PROVIDER=smtp` + `SMTP_*` / `EMAIL_FROM`. Local/dev may use `console` (logs only). **Production forbids console** — see [DEPLOYMENT.md](./DEPLOYMENT.md) |
| **WhatsApp** | ISP's own number, optional | Support number in branding opens deep links. With *Connect WhatsApp* (S9) chats arrive in the Inbox and the assistant can answer, within Meta's 24-hour window. Templates are not built |
| **In-app** | Always on | Subscriber inbox; controlled by `notification_prefs.enableInApp` for automated events |

### Email vs SMS (configure once on Render)

- **Email = SMTP.** Africa’s Talking is **SMS only**. Do not put AT credentials in `SMTP_*`.
- **Local:** `EMAIL_PROVIDER=console` prints messages to API logs (no delivery).
- **Production:** `EMAIL_PROVIDER=smtp` with a real relay (recommend [Resend SMTP](https://resend.com/docs/send-with-smtp) or Amazon SES SMTP). Set `EMAIL_FROM` to a verified domain.
- **Flows that send email** (platform SMTP; does **not** debit ISP SMS credits):
  - Staff invite + email verify + staff password reset
  - Subscriber password reset **when the matched customer has an email** (else SMS set-password link, which does debit credits)
  - Ops / security / STK spike alerts (`ALERT_EMAIL_TO`)
  - Platform dunning / low-balance notices to the ISP owner
- **Flows that send SMS** (AT): marketing/broadcasts, lifecycle renewals/suspend/tickets, OTP login, SMS password reset, optional `ALERT_SMS_TO`.

**Settings → Notifications** (per tenant):

- `enableSmsRenewals` — renewal / expiry / suspension SMS
- `enableInApp` — automated in-app inserts
- `channelOrder` — preference order (`in_app`, `sms`) for future multi-channel pickers
- `sms.senderId` — registered AT sender (falls back to platform `AT_SENDER_ID`)
- **Advanced (collapsed):** `sms.atUsername` + `sms.atApiKey` (encrypted at rest) — hide from day-to-day ISP ops

OTP login SMS always uses the platform sender path and ignores marketing prefs.

## SMS billing (prepaid segments)

Platform buys Africa’s Talking wholesale; each ISP holds a **prepaid segment balance** (`tenant_message_balances` + append-only `tenant_message_ledger`). Debit **before** enqueue/send.

| Billable (debit ISP wallet) | Not debited |
| --- | --- |
| Marketing / broadcasts | In-app notifications |
| Lifecycle SMS (renewal, suspend, tickets) | Staff invite / verify / password-reset **email** |
| OTP login SMS + SMS password reset | Platform dunning email/SMS to ISP owner (`platformPaid`) |

- **1 segment ≈ 160 GSM-7 characters** (UCS-2 / emoji ≈ 70 chars per segment; long templates can be 2–3 segments). Counter: `sms-segments.ts`.
- Default price **KES 1 / segment** (platform can override per tenant). AT list ≈ KES 0.80 — markup keeps OTP + renewals from erasing SaaS margin.
- **Fail closed** for marketing/broadcasts at 0 credits (`INSUFFICIENT_SMS_CREDITS`). **OTP / SMS reset** soft-fails unpaid (generic auth response; delivery log `skipped_unpaid`).
- New tenants: `enableSmsRenewals = false` until the wallet is funded.
- BYO AT key: delivery logged, **no** platform debit.
- Low balance: email owner (+ `ALERT_EMAIL_TO` / alerts module); admin banner.
- Every SMS/email attempt → `message_delivery_logs` (status, segments, provider id, error).

Admin: **Billing** (buy SMS credits via platform Till/bank claim or STK) and **Settings → Messaging** (balance, ledger). Platform: **Receiving** (Till/bank + KES/segment) + **SMS credits** (manual grant) + Billing claims. See [SAAS_BILLING.md](./SAAS_BILLING.md) and [PRICING_UNIT_ECONOMICS.md](./PRICING_UNIT_ECONOMICS.md).

**Auth integration:** `MessagingService.sendAuthSms` / `MessagingCreditsService.tryDebitForAuthSms` for OTP and SMS password reset.

## Why not a per-ISP SMS gateway in v1

ISPs sometimes ask to “bring their own SMS provider with webhooks”. We defer that because:

1. **Complexity** — every provider has different auth, DLRs, rate limits, and payload shapes; multi-provider webhook hell slows the pilot.
2. **Deliverability** — shared AT reputation + registered sender IDs is more predictable than dozens of unvetted SMPP/HTTP gateways.
3. **Fraud / pumping** — platform metering + one AT account makes cost spikes and OTP abuse visible; arbitrary BYO endpoints hide spend and invite callback spoofing.

Later we can add more AT-style adapters. WhatsApp support chat is live (S9); WhatsApp templates for notifications are not built.

## Message templates

Table `message_templates` (`tenant_id`, `event_key`, `channel`, `body`, `active`).

Seeded on tenant create for:

`payment_success`, `payment_failed`, `renewal_reminder_3d`, `renewal_reminder_1d`, `expiry_today`, `service_suspended`, `service_restored`, `outage`, `ticket_update`

(each with `in_app` + `sms` rows).

Placeholders: `{{name}}` `{{plan}}` `{{amount}}` `{{account}}` `{{paybill}}` `{{due_date}}`.

Admin: `/admin/templates` · API: `GET/POST/PATCH/DELETE /message-templates`, `POST /message-templates/preview`.

ISPs can **create** custom templates (`event_key=broadcast`) for broadcasts, with a clickable `{{var}}` chip picker and preview. System event keys remain seeded one-per-channel.

Broadcasts may pass `templateId` to reuse a template body (honest `smsStatus`: `not_requested` | `queued` | `failed`).

## Conditional offers

Campaigns may set `offerRules`:

```json
{
  "audience": "expiring_in_days",
  "audienceDays": 3,
  "offerType": "extra_days",
  "offerValue": 5,
  "stackWithVoucher": false,
  "requirePayBeforeDue": true
}
```

Audiences: `active` | `expiring_in_days` | `expired` | `inactive_days`.  
Types: `extra_days` | `amount_off_fixed` | `percent_off`.

Evaluation:

- Pay sheet / `ensureInvoiceForPlan` attaches the best live offer to the invoice (`campaign_id`, `offer_extra_days`, discount).
- Daily billing-cycle job notifies once per offer per customer (`campaign_events.offer_notified`, idempotent).
- Voucher stacking: default **no stack** for money offers (voucher wins); `extra_days` still applies; `stackWithVoucher: true` sums discounts capped at subtotal.

Example: “Customer service week — pay before due, get +5 days or KES 400 off” → two campaigns (or one with the chosen type) with `expiring_in_days` + window.

## Worker jobs

`BillingCycleProcessor` (every 15 min per tenant):

1. Renewal invoices / auto-settle from credit  
2. `renewal_reminder_3d` / `renewal_reminder_1d` via templates + prefs  
3. Suspend after grace (quiet hours + blast-radius) + `service_suspended`  
4. Conditional offer notify pass  

## Honest SMS status

Broadcasts never claim “sent” without a sender. If SMS was requested but no tenant/platform sender ID exists, `smsStatus=failed` with `smsError` explaining configuration — in-app delivery still proceeds.

## Phase 2 (not built)

- WhatsApp Cloud API utility/auth templates  
- Multi-provider SMS webhooks / arbitrary BYO gateways  
- M-Pesa STK auto top-up for SMS credits (manual platform credit in v1)  
- DLR / delivery-report reconciliation UI  

## Slow providers

One-time codes are sent after the database transaction commits, and mail connections give up after 10 to 20 seconds, so a slow SMS or mail provider cannot use up the database connections that payments need.
