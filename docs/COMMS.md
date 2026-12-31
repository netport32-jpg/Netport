# NetPort communications (pilot)

How NetPort sends SMS, email, in-app notices, and conditional offers for ISP tenants.

## Channel model (v1 hybrid)

| Channel | Who owns it | Pilot behaviour |
| --- | --- | --- |
| **SMS** | **Platform Africa's Talking** (default) | Metered per tenant / segment; optional branded `sms_sender_id`. BYO AT key is Advanced-only (collapsed in Settings) — prefer platform for pilot simplicity |
| **Email** | **Platform only** (not Africa’s Talking) | `EMAIL_PROVIDER=smtp` + `SMTP_*`, or `EMAIL_PROVIDER=resend` + `RESEND_API_KEY`; both with `EMAIL_FROM`. See [Email](#email). Local/dev may use `console` (logs only). **Production forbids console** — see [DEPLOYMENT.md](./DEPLOYMENT.md) |
| **WhatsApp** | ISP's own number, optional | Support number in branding opens deep links. With *Connect WhatsApp* (S9) chats arrive in the Inbox and the assistant can answer, within Meta's 24-hour window. Templates are not built |
| **In-app** | Always on | Subscriber inbox; controlled by `notification_prefs.enableInApp` for automated events |

### Email vs SMS (configure once on Render)

- **Email = SMTP or Resend's API.** Africa’s Talking is **SMS only**. Do not put AT credentials in `SMTP_*`.
- **Local:** `EMAIL_PROVIDER=console` prints messages to API logs (no delivery).
- **Production:** `EMAIL_PROVIDER=smtp` with a real mail server, or `EMAIL_PROVIDER=resend`. Set `EMAIL_FROM` to a verified domain.
- **Flows that send email** (does **not** debit ISP SMS credits):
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

## Email

Code: `backend/src/messaging/` (`email-html.ts` the look, `senders.ts` SMTP and Resend, `email-guard.service.ts` addresses and limits, `email.controller.ts` the webhook).

**Who it is from.** Always the address in `EMAIL_FROM`. Mail from an ISP shows the ISP's name, logo, colour and support contact, and answers go to the ISP's support email (Settings → Branding). Without one, and for NetPort's own mail, answers go to `EMAIL_REPLY_TO`. Every mail has a plain-text part and no tracking. Only links to NetPort or to the ISP's own domain can be clicked, so text typed by a stranger cannot become a link.

**Addresses that do not work.** Resend reports to `POST /webhooks/resend` (signed; refused when `RESEND_WEBHOOK_SECRET` is empty). After a permanent bounce or a spam report nothing more is sent to that address: the delivery log says `skipped_address` with the reason, and staff see it on the customer page. Entering another address clears it. Password links and sign-in codes then go by SMS (password links only where the ISP allows SMS links).

- The list is per ISP: one ISP never learns that another writes to the same person. Reports that name no ISP (NetPort's own mail, or any mail sent by SMTP) count for everybody. That is why the API is better than Resend's SMTP.
- Only a keyed hash of the address is stored. Changing `TOKEN_HASH_SECRET` empties the list in effect.
- An address listed by mistake: take it off the suppression list at Resend first, then the platform owner calls `POST /platform/email/unblock` with `{"email": "..."}`. There is no screen for this yet.

**Limits** (`EMAIL_DAILY_LIMIT`, `EMAIL_MONTHLY_LIMIT`; 0 = off). Counted per UTC day and month, as Resend does: a new day starts at 03:00 in Nairobi.

| Mail | Goes out until |
| --- | --- |
| Sign-in codes, password links, customer notices, invites, email checks, NetPort's bills, suspension and deletion notices, on-call pages, alerts | Never held back by our count |
| Messages to an ISP's team | 90% |
| Everything else | 80% |

Held mail (`waiting` in the delivery log) goes out in the first 20 minutes of the next day. After 3 days, or when its link would have expired, it is dropped and logged as `failed`. At 80% the platform owner is warned once a day, and once a month for the monthly limit. When Resend itself says the limit is used up, queued mail waits in the same way; a sign-in code cannot wait and fails.

### Moving to Resend (live since 31 December 2026)

Steps 1 to 5 are done, and a real password link passed SPF, DKIM and DMARC. Still open in step 6: the test with an address that bounces. The `SMTP_*` settings stay for now as the way back.

1. **Account.** Create a Resend account and add the domain `mail.netport.co.ke`. Leave open and click tracking off.
2. **DNS** for netport.co.ke. Copy the exact names and values from Resend; they can differ from this list.
   - DKIM: TXT `resend._domainkey.mail`
   - SPF and bounces: CNAMEs `rsend.mail` and `send.mail`, DNS only (Cloudflare's proxy off)
   - DMARC: the domain's own `_dmarc` TXT record (`p=none`) also covers `mail.netport.co.ke`. After two weeks of good reports change `p=none` to `p=quarantine`, later to `p=reject`.
   - Wait until Resend shows the domain as verified.
3. **Mailbox.** Make sure `support@netport.co.ke` receives mail: answers go there.
4. **Webhook.** In Resend add `{API_PUBLIC_URL}/webhooks/resend` with the events `email.bounced`, `email.complained`, `email.suppressed` and `email.failed`. Copy its signing secret.
5. **Settings**, on the API and on the worker, in the Render dashboard. Do not sync `render.pilot.yaml` for this: it resets live settings.

   ```bash
   EMAIL_PROVIDER=resend
   RESEND_API_KEY=re_...            # a key that may only send, for this domain only
   RESEND_WEBHOOK_SECRET=whsec_...
   EMAIL_FROM=NetPort <no-reply@mail.netport.co.ke>
   EMAIL_REPLY_TO=support@netport.co.ke
   EMAIL_DAILY_LIMIT=100
   EMAIL_MONTHLY_LIMIT=3000
   ```

6. **Check.** Send yourself a password link and look at it in Gmail (*Show original* must say PASS for SPF, DKIM and DMARC). Then give a test customer the email `bounced@resend.dev` and ask for a password link: the customer page must say that the address does not work.

Back to the old way: set `EMAIL_PROVIDER=smtp` and the old `EMAIL_FROM`. Keep the `SMTP_*` settings until Resend has worked for a while.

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
