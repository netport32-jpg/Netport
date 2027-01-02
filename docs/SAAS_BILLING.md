# ISP → NetPort SaaS billing

How NetPort (platform owner) bills ISPs for the product, collects payment on the **owner’s Till/bank**, and keeps each ISP's message balance. Subscriber M-Pesa never passes through NetPort.

## Product decisions

| Decision | Choice |
| --- | --- |
| **Price** | One standard price for everyone (`platform_plans.id = 'starter'`, shown as **NetPort**; migration 0044, 24 December 2026): **3% of hotspot sales + KES 25 per active PPPoE customer**, at least **KES 500** in a month with any activity. Every feature, no limits. Model `active_plus_hotspot`. Hotspot sales are online payments for hotspot packages (M-Pesa, Paystack and the other online gateways), never cash, vouchers or reseller sales. A customer is counted one way only. The share is **invoiced separately**, never skimmed from the ISP's Paybill. ISPs above 10,000 customers: agree a price and set it on the ISP's page (*Agreed price for this ISP*); the minimum still applies. `enterprise` is the *Custom* plan; `growth` and `scale` are switched off. Prices exclude VAT. |
| **Sales that count** | Payments that were credited, once each, less what was refunded (`backend/src/payments/income.ts`, the same rule as every income report). Repeats of a payment, account credit, vouchers, and money that is held or unmatched do not count |
| **Changing the price** | *Platform → Prices*. It applies from each ISP's next bill. The website reads it from `GET /public/pricing`; `DEFAULT_PRICING` in `src/config/pricing.ts` is only what shows until that loads. The KES 500 minimum is left off the price cards on purpose; it is in the terms, Help and the ISP's billing page. |
| **Nothing upfront** | 14 days free (`TRIAL_DAYS`), no card. The tick after `trial_ends_at` turns the ISP `active` and emails them that nothing is due. |
| **Billing date** | Each ISP's months start on the day its trial ended. Joins 1 Jan → free until 15 Jan → first bill 15 Feb for 15 Jan–14 Feb → then the 15th of each month (the 31st becomes the last day of short months). `billingPeriods` in `saas-billing.rules.ts`. |
| **Plan change** | **Upgrade immediate**; **downgrade deferred** to `billing_period_end` via `pending_plan_tier`. |
| **Payment** | Recommended: **Pay online with Paystack** (card, M-Pesa, Apple Pay, bank) from *Billing → Plan & payments* → `POST /saas-billing/invoices/:id/checkout` opens Paystack's page; the ISP returns to `?paystack=<ref>` and `POST /saas-billing/checkout/:reference/confirm` verifies with Paystack; the signed webhook `POST /webhooks/paystack-platform` (signed with the platform secret key) confirms it even if the ISP closes the tab; both paths re-check the transaction with Paystack before marking the invoice paid. The key lives encrypted in *Platform → Receiving* (migration 0028). Also: **instructions + claim**. Optional **STK to platform Till** when receiving settings have Daraja passkey (+ env or own-app keys). Same Till/bank for SaaS invoices **and** SMS credit purchases. |
| **Starting a plan** | Removed on 24 December 2026: nobody pays a first month in advance. A `plan_start` payment made before that still settles into credit. |
| **Advance credit** | Not stored: credit = paid advance invoices − `credit_applied_kes` on non-void invoices. `invoiceMonth` takes it off the month's gross; fully covered → invoice `paid`, reference `ADVANCE`, no review needed. Voiding a bill gives its credit back. |
| **Receipt codes** | Only for reconciliation. Online payments (STK, Paystack) confirm by themselves: `GET /saas-billing/payments/:id` follows one (queries Daraja STK status after 25 s; re-verifies Paystack). If it never shows: `POST /saas-billing/payments/:id/claim {reference}` → `pending_approval` for the platform owner. Manual Paybill/Till/bank payments use `claim`. A code is accepted once (`REFERENCE_ALREADY_USED`, unique `(provider, provider_receipt)`). |
| **Demo ISPs** | *Platform → the ISP → Demo ISP* (migration 0064). A demo ISP gets no bills, its SMS go only to the numbers listed for it, and it is left out of income, growth and customer totals (`notDemo` in `backend/src/platform/demo.ts`; every new NetPort-wide total must use it). It cannot be one while it has an unpaid or draft bill. If it took real payments lately, a second platform owner must approve. |
| **SMS top-up** | By amount: `amountKes` (at least KES 50, `TOPUP_TOO_SMALL`) adds that amount plus the bonus to the message balance, in money; `segments` still accepted. Exactly one of the two. Pages: *Messages* and *SMS & AI credits*. See [COMMS.md](./COMMS.md). |
| **On pay success** | Invoice → paid; tenant → `active`; `billing_period_end` extended ~1 month; purge cleared. SMS claims credit `tenant_message_balances`. |
| **Due and late** | 7 days to pay. Emails: the bill, 2 days before the due date, on the day, when late, when paused, and 7 days and 1 day before deletion (`platform_invoices.reminder_stage` keeps reminders to one each). The console shows the bill on every page to staff who can pay (`GET /saas-billing/notice`). Paused 3 days after the due date (`suspend_after_days`). |
| **Grace** | Default **30 days** after suspension (`suspension_grace_days`: 7 \| 14 \| 30 on receiving settings). |
| **Purge** | After grace: `purge_scheduled` → erased (see *Deleting an ISP*). Irreversible. Owner can extend grace / cancel purge. |

## Status enum & gates

```
trial → active → past_due → suspended → purge_scheduled → erased
deleted by the owner: cancelled (restorable for 30 days) → erased
```

| Status | Admin (staff) | Subscriber portal | Notes |
| --- | --- | --- | --- |
| `trial` / `active` | Full | Full | Normal |
| `past_due` | Full (banner) | Full | Invoice overdue; dunning emails |
| `suspended` | **Only** `/saas-billing/*` + `/auth/*` | **Hard blocked** (`TENANT_SUSPENDED`) | Data retained |
| `purge_scheduled` | Same as suspended | Hard blocked | Grace ended; purge job imminent |
| `cancelled` | None | None | Deleted by the owner, or the stand-in row of an erased ISP (`erased_at`) |

**Always open:** `@Public()` webhooks (`/webhooks/lnm/**`, `/webhooks/paystack-platform`), health, platform-owner console.

## Automation (billing tick ~15 min)

`PlatformLifecycleService.runLifecycleTick` (also **Platform → Billing → Run lifecycle**):

1. Apply deferred plan downgrades  
2. Mark open invoices past `due_at` → `overdue`; tenants `active` → `past_due`  
3. Suspend after `suspend_after_days` overdue (default 3); set `scheduled_purge_at = now + grace`  
4. Warn 7 days and 1 day before `scheduled_purge_at`; mark `purge_scheduled` when it is reached  
5. Unless erasing is paused (steps 4 and 5): erase ISPs whose `scheduled_purge_at` has come: unpaid ones and ones the owner deleted. An ISP on legal hold, or with a customer on legal hold, is never erased (see SECURITY.md, *How long records are kept*).
6. Turn finished trials `active`; bill every ISP whose month has ended, then send due reminders  

Dunning rules (email/SMS) remain on **Platform → Billing**.

### Monthly bills

- A month is counted **once**, right after it ends, and `tenants.billed_through` remembers it. Counting later would include customers who left before the month and have since come back, because a subscription keeps its first start date.
- No active customers and no sales in the month: no bill. (An agreed flat fee is always billed.)
- One ISP's failure is logged and tried again on the next tick; it doesn't stop the others. Two workers can't bill the same ISP twice (advisory lock).
- Bills go out by themselves. With *Wait for my approval before bills go out* (Platform → Billing) they wait as **drafts** the ISP can't see, and the 7 days start when you send them.
- A cancelled bill stays cancelled unless you press *Create bills that are due*.
- If a manual invoice already covers part of the month, the new one is a draft, with a warning.
- Money paid ahead is taken off first; a bill it covers in full is marked paid.

### Limits and features (S10)

`platform_plans` holds limits (active subscribers, routers, staff, sites) and `feature_keys`. Exceptions per ISP are in `tenants.entitlement_overrides` (Platform → the ISP → *Limits and features*).

- A limit only stops **adding**. Payments, renewals and reconnects are never blocked, and losing a feature never switches off what customers already use.
- From 10 upwards there is 10% of slack; smaller limits are exact. The owner gets one email when a limit is nearly full.
- Free trial: every feature, as many customers as they have (unless `TRIAL_SUBSCRIBER_CAP` is set).

### Usage and health (S10)

Every hour each ISP's usage is saved in `tenant_usage_daily`, and a health score in `tenant_health` (sign-ins, payments, routers, growth, tickets, unpaid invoices). Platform → ISP health lists the worst first. The owner gets an email when an ISP is red twice in a row.

## Data model

- `platform_receiving_settings` — singleton Till/bank + grace/SMS price + encrypted Daraja secrets (AAD `netport:global`)  
- `platform_payments` — ISP claims/STK (`saas_invoice` \| `sms_credits`)  
- `platform_invoices` / `platform_plans` — existing catalogue + invoices  
- Tenant: `billing_period_end`, `pending_plan_tier`, `suspended_at`, `scheduled_purge_at`  

Migration: `backend/drizzle/0009_saas_owner_billing.sql`.

## API surfaces

| Who | Paths |
| --- | --- |
| ISP staff | `GET /entitlements` (plan, limits, features) |
| Platform | `POST /platform/billing/generate-monthly\|approve`, `PATCH /platform/invoices/:id` (drafts), `GET /platform/health`, `GET /platform/tenants/:id/usage`, `PUT /platform/tenants/:id/entitlements` |
| ISP staff | `GET/POST /saas-billing/**` (summary, notice, claim, STK, SMS); follow a payment `GET payments/:id`, reconcile `POST payments/:id/claim` |
| Platform | `GET/PUT /platform/receiving`, `GET/POST /platform/payments/:id/approve\|reject`, `POST /platform/billing/lifecycle/run`, invoices mark-paid |
| Webhook | `POST /webhooks/lnm/platform/stk/:token` |

## UI

- **Admin → Billing → Plan & payments** (`/admin/billing`) — price, next bill date, this month so far, pay bills (M-Pesa prompt, Paystack, or Paybill/Till/bank + code), receipts  
- **Admin → SMS & AI credits** (`/admin/billing/sms`) — top up by amount, recent top-ups  
- **Platform → Receiving** — Till/bank + grace  
- **Platform → Billing** — invoices, claims queue, lifecycle run  
- **Platform → Prices** — hotspot %, PPPoE rate, minimum; limits and features  
- **Platform → Messaging** — manual SMS grant  

## ENV (optional)

Prefer DB receiving config. Optional fallback for STK consumer key/secret:

- `MPESA_PLATFORM_CONSUMER_KEY` / `MPESA_PLATFORM_CONSUMER_SECRET` when credential mode = `platform_app`  
- Passkey always stored encrypted in DB  
- `API_PUBLIC_URL` for STK callback URL  

## Test plan (happy path)

1. Platform → Receiving: enable Till, set shortcode, instructions (or STK + passkey). Set 3 days before pausing, 30 before deletion.  
2. Platform → Prices: confirm the standard prices.  
3. Platform → Billing: generate / create invoice for a trial/active tenant.  
4. Admin → Billing (as ISP): see invoice + Till instructions; submit claim **or** STK.  
5. Platform → Billing: approve claim (or wait for STK callback) → tenant `active`, `billing_period_end` set.  
6. Admin → Billing: top up the message balance (claim/STK) → approve → balance rises.  
7. **Suspend loop:** set invoice overdue (or run lifecycle after due) → `past_due` → `suspended` → admin locked except Billing; subscriber login fails with ISP suspended message.  
8. Pay during grace → restore `active`, clear `scheduled_purge_at`.  
9. Or let grace expire → `purge_scheduled` → lifecycle hard-deletes (irreversible — use a throwaway tenant).  

## Related

- [PRICING_UNIT_ECONOMICS.md](./PRICING_UNIT_ECONOMICS.md)  
- [COMMS.md](./COMMS.md) — SMS prepaid ledger  
- [MPESA.md](./MPESA.md) — subscriber collection (separate from this flow)  

## Closing at the owner's request

Plan & billing, *Close this account* (`/saas-billing/closing`, owner only, fresh identity check). It closes at the end of the billing month, or of the free trial. Until then nothing changes and the owner can cancel. Platform → ISPs lists the requests, and the team gets an email.

On the day, after the last bill is made, the lifecycle job sets `suspended` + `closed_at` and removes any erase date. Everything can be read and downloaded, nothing changed; the customer app and online payments stop; no router is touched. Paying the last bill or *Reactivate* does not open it: *Open again* on the request does. Nothing is deleted by itself: deleting a closed ISP is a separate decision.

## Deleting an ISP

- **Erasing is paused** (`TENANT_ERASURE_ENABLED=false`, the default) until the retention policy is approved: no ISP is erased, none is marked `purge_scheduled`, and no page or message gives a deletion date. Dates are still stored, so ISPs past their date would go on the first run after it is turned on, without a new warning: give each a new date first. The rest of this section describes erasing when it is on.
- **Owner console → Tenants → Delete** signs everyone out at once and sets `scheduled_purge_at` 30 days ahead. Until then **Deleted filter → Restore** (`POST /platform/tenants/:id/restore`) brings it back as it was. A late payment is recorded but does not cancel the date.
- Erasing removes the tenant row, and every ISP table cascades from it. NetPort's own issued invoices and the successful payments for them stay for tax (at least 5 years): they move to a stand-in tenant (`erased_at` set) that holds only the company name. Payer phone numbers and raw provider data are dropped. Draft invoices and failed payments go.
- An erase that fails is logged and tried again on the next run; nothing is half deleted.
- ISPs deleted before migration 0046 get 30 days from the day it runs.
- With an S3 bucket set, files under `tenants/{id}/` and `private/{id}/` in the bucket are **not** removed yet. Without one (today) files are in the database and go with the rest.

`purgeDueTenants` deletes in one statement on the maintenance connection (15-minute limit). Every foreign key to customers, payments, invoices and similar has its own index (migration 0031): an ISP with 700 customers and 11,200 sessions takes about 7 seconds.

When more than one in five active customers would be cut off at once, disconnections pause and the ISP owner gets an email, once a day while it lasts. Hour and hotspot packages are not counted and end as normal.
