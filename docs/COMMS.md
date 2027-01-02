# NetPort communications (pilot)

How NetPort sends SMS, email, in-app notices, and conditional offers for ISP tenants.

## Channel model (v1 hybrid)

| Channel | Who owns it | Pilot behaviour |
| --- | --- | --- |
| **SMS** | **NetPort's line** (default), or the ISP's own gateway | NetPort's providers (Platform, *SMS and credits*: Texin, TalkSasa and others, cheapest first) with Africa's Talking from the environment as the last resort. Paid from the ISP's message balance. An ISP can add its own providers under Messages, Settings; NetPort's line is then the fallback, if the ISP allows it |
| **Email** | **Platform only** (not Africa’s Talking) | `EMAIL_PROVIDER=smtp` + `SMTP_*`, or `EMAIL_PROVIDER=resend` + `RESEND_API_KEY`; both with `EMAIL_FROM`. See [Email](#email). Local/dev may use `console` (logs only). **Production forbids console** — see [DEPLOYMENT.md](./DEPLOYMENT.md) |
| **WhatsApp** | ISP's own number, optional | Support number in branding opens deep links. With *Connect WhatsApp* (S9) chats arrive in the Inbox and the assistant can answer, within Meta's 24-hour window. Templates are not built |
| **In-app** | Always on | Subscriber inbox; controlled by `notification_prefs.enableInApp` for automated events |

### Email vs SMS (configure once on Render)

- **Email = SMTP or Resend's API.** Africa’s Talking is **SMS only**. Do not put AT credentials in `SMTP_*`.
- **Local:** `EMAIL_PROVIDER=console` prints messages to API logs (no delivery).
- **Production:** `EMAIL_PROVIDER=smtp` with a real mail server, or `EMAIL_PROVIDER=resend`. Set `EMAIL_FROM` to a verified domain.
- **Flows that send email** (does **not** use the ISP's message balance):
  - Staff invite + email verify + staff password reset
  - Subscriber password reset **when the matched customer has an email** (else SMS set-password link, which does use the balance)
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

Steps 1 to 5 are done, and a real password link passed SPF, DKIM and DMARC. The test in step 6 with an address that bounces passed on 31 December 2026. The `SMTP_*` settings stay for now as the way back.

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

## SMS billing: the message balance

NetPort buys SMS in bulk and sells them to ISPs. Each ISP has a balance **in money** (`tenant_message_balances.balance_cents`, whole cents of KES) and a list of every amount in and out (`tenant_message_ledger`, never changed).

| Paid from the balance | Free for the ISP |
| --- | --- |
| Broadcasts and offers | In-app notices and email |
| Notices (renewal, receipt, suspension, tickets, outages) | SMS to the ISP's own staff (class `staff`) |
| Sign-in codes and SMS password resets | NetPort's own messages to the ISP (`platformPaid`) |
| | Anything the ISP's own gateway carries |

- **Price.** One SMS part is up to 160 characters (70 with emoji or other special letters; longer texts are 153 / 67 a part). Parts × the ISP's price (default KES 0.60, set per ISP on the platform) is taken **before** the send and kept on the row.
- **Demo ISPs** send SMS only to the numbers NetPort listed for them; every other message is kept as "Not sent (demo ISP)" and costs nothing.
- **Top-up.** From KES 50. Extra money: 3% from KES 1,000, 6% from 5,000, 10% from 10,000. Added in the same transaction that confirms the payment, once (`platform_payments.credit_cents`).
- **Too little money.** The message is not sent (`skipped_unpaid`, "Not sent (no balance)"); a broadcast is refused as a whole (`INSUFFICIENT_SMS_CREDITS`). Codes and password resets may take the balance to **-KES 20** (`AUTH_OVERDRAFT_CENTS`); the next top-up repays it.
- **Refund.** When every provider refuses, the exact charge comes back once (a unique index guards it). Accepted but not delivered is not refunded: the provider charges for it.
- **No answer.** A timeout or a broken connection can mean that the SMS was sent. Then NetPort stops, keeps the charge and shows "Not sure"; it never sends the same message again by itself. Only codes go on to the next provider, because somebody is waiting.
- **Warnings.** Each ISP sets a first level and an optional urgent one in KES (`messages.wallet`, `GET`/`PATCH /messaging/warnings`; default KES 60 and half of it). One warning per level and one when not even one more SMS can be paid: an email to the owner and the chosen staff, an optional SMS from the balance, a notice in the console for everyone who can top up, and an alert to NetPort. `warned_stage` is claimed under the row lock, so many sends at once warn once; a top-up above a level arms it again, a refund does not. The `message-balances` job (every 15 minutes) sends what failed. An ISP whose own gateways send everything and never bought a balance is not warned.
- **Bulk sends.** The compose screen says when a send would leave the balance at or below a level. Broadcasts, outage messages sent by staff, "remind all", compensation SMS and sending again are refused as a whole when the balance cannot pay for all.
- **NetPort's own stock.** Checked every hour. Platform, SMS and credits: a level per provider, a warning when it is below, and another when a provider has not said what is left for a day.

### From SMS to money (release 0054)

Migration `0054` turns each balance into money at that ISP's own price, rounded up. `balance_segments` stays and is kept in step, so the previous version still works while the release goes out and after a rollback. What that version adds or takes after the migration is the difference `balance_segments - converted_segments`; the new version counts it once, under the row lock, as a `conversion` row. Compare before and after the release (reads only):

```
node dist/cli/message-balances.js
```

Before the release the built file is not on the server yet: run the same query from a computer with the new build and read access to the database.

### Messages page

`/admin/messages` (`messages.view`): every message with its result, the reason in plain words, a CSV with masked numbers. `messages.resend` sends again, `messages.wallet` sees and tops up the balance, `messages.gateways` changes gateways, sender name and low balance level.

- **Texts** are kept encrypted for 90 days, only for kinds listed in `messaging/kept-text.ts`, and never for codes, passwords and texts with a private link. They go when the customer is erased.
- **Sending again** goes to the customer's phone as it is now, once per message however often it is pressed, never for something delivered, and offers only with consent. Night hours are not checked: a person pressed the button.
- **Whether it arrived.** ISP gateways report to their own address. Texin is asked after 2, 10 and 60 minutes (`/api/check_status`); its documentation names only the status `sent`, so other words count as "Sent" except a plain `delivered`, `failed` or `undelivered`. For NetPort's Africa's Talking account set the delivery report address to `{API_PUBLIC_URL}/webhooks/sms/platform/{SMS_INBOUND_TOKEN}/dlr`. TalkSasa's documentation needs a login, so its messages stay "Sent".

### NetPort's stock

Platform, *SMS and credits* shows the SMS left at providers that can be asked (Texin), what ISPs paid for and did not use, and a warning when the stock may not cover it. Checked every hour; the owner gets one alert (only when every provider in use tells what is left).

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
- At most one offer a day per customer (Kenya time), across campaigns and bulk messages: the unique row in `offer_sends` holds the limit. Bulk messages carry `kind`: `offer` (consent and the daily limit apply) or `notice` (neither applies). Without `kind`, type `promo` is an offer and every other type a notice.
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
- Automatic top-up when the message balance is low  

## Slow providers

One-time codes are sent after the database transaction commits, and mail connections give up after 10 to 20 seconds, so a slow SMS or mail provider cannot use up the database connections that payments need.
