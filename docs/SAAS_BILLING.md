# ISP → NetPort SaaS billing

How NetPort (platform owner) bills ISPs for the product, collects payment on the **owner’s Till/bank**, and meters prepaid SMS credits. Subscriber M-Pesa never passes through NetPort.

## Product decisions

| Decision | Choice |
| --- | --- |
| **Plan model** | Three tiers on `platform_plans` (December 2026, migration 0026): **Starter** KES 25 per active home customer + 2.5% of hotspot sales, at least KES 1,000, up to 500 customers / 3 routers / 3 staff / 1 site; **Growth** KES 20 (KES 15 above 1,500) + 2%, at least KES 5,000, no limits; **Pro** (id `scale`) KES 25 (KES 20 above 1,500) + 2%, at least KES 15,000, every feature. Model `active_plus_hotspot`; columns `minimum_kes`, `volume_from`, `volume_rate_kes`. Hotspot share counts only M-Pesa and Paystack hotspot payments, never cash, vouchers or reseller sales, and is **invoiced separately**: never a skim of the ISP's Paybill. An agreed per-ISP rate drops the volume price but keeps the minimum. `enterprise` is inactive. Prices exclude 16% VAT. Older models (`flat_monthly`, `per_active_subscriber`, `percent_of_collections`) still work for overrides. |
| **Plan change** | **Upgrade immediate**; **downgrade deferred** to `billing_period_end` via `pending_plan_tier`. |
| **Payment** | Recommended: **Pay online with Paystack** (card, M-Pesa, Apple Pay, bank) from *Billing → Plan & payments* → `POST /saas-billing/invoices/:id/checkout` opens Paystack's page; the ISP returns to `?paystack=<ref>` and `POST /saas-billing/checkout/:reference/confirm` verifies with Paystack; the signed webhook `POST /webhooks/paystack-platform` (signed with the platform secret key) confirms it even if the ISP closes the tab; both paths re-check the transaction with Paystack before marking the invoice paid. The key lives encrypted in *Platform → Receiving* (migration 0028). Also: **instructions + claim**. Optional **STK to platform Till** when receiving settings have Daraja passkey (+ env or own-app keys). Same Till/bank for SaaS invoices **and** SMS credit purchases. |
| **Starting a plan (Dec 2026)** | A trial ISP picks a plan in *Billing → Plan & payments* and pays the **first month in advance**: `max(plan minimum, home customers today × rate)`, no hotspot share. `GET /saas-billing/plan/:tier/quote`, then `POST .../plan/:tier/checkout` (Paystack, reference `np_pln_…`), `.../stk` (M-Pesa prompt) or `.../claim` (Paybill/Till/bank code). Payment kind `plan_start`, tier in `raw.planTier`. On success: a paid invoice with `billing_basis.kind = 'advance'`, tenant `active` on that tier, `billing_period_end = max(now, trial end) + 1 month` (trial days kept). Once per ISP (`PLAN_ALREADY_STARTED`); only from trial (`ALREADY_ON_PLAN`). |
| **Advance credit** | Not stored: credit = paid advance invoices − `credit_applied_kes` on non-void invoices. `invoiceMonth` takes it off the month's gross; fully covered → invoice `paid`, reference `ADVANCE`, no review needed. Voiding a bill gives its credit back. |
| **Receipt codes** | Only for reconciliation. Online payments (STK, Paystack) confirm by themselves: `GET /saas-billing/payments/:id` follows one (queries Daraja STK status after 25 s; re-verifies Paystack). If it never shows: `POST /saas-billing/payments/:id/claim {reference}` → `pending_approval` for the platform owner. Manual Paybill/Till/bank payments use `claim`. A code is accepted once (`REFERENCE_ALREADY_USED`, unique `(provider, provider_receipt)`). |
| **SMS top-up** | By amount: `amountKes` (at least KES 50, `TOPUP_TOO_SMALL`) buys `floor(amount ÷ price per segment)`; `segments` still accepted. Exactly one of the two. Page: *Billing → SMS credits*. |
| **On pay success** | Invoice → paid; tenant → `active`; `billing_period_end` extended ~1 month; purge cleared. SMS claims credit `tenant_message_balances`. |
| **Grace** | Default **14 days** after suspension (`suspension_grace_days`: 7 \| 14 \| 30 on receiving settings). |
| **Purge** | After grace: `purge_scheduled` → hard delete tenant row (cascades). Irreversible. Owner can extend grace / cancel purge. |

## Status enum & gates

```
trial → active → past_due → suspended → purge_scheduled → cancelled (deleted)
```

| Status | Admin (staff) | Subscriber portal | Notes |
| --- | --- | --- | --- |
| `trial` / `active` | Full | Full | Normal |
| `past_due` | Full (banner) | Full | Invoice overdue; dunning emails |
| `suspended` | **Only** `/saas-billing/*` + `/auth/*` | **Hard blocked** (`TENANT_SUSPENDED`) | Data retained |
| `purge_scheduled` | Same as suspended | Hard blocked | Grace ended; purge job imminent |
| `cancelled` | None | None | Soft/hard purged |

**Always open:** `@Public()` webhooks (`/webhooks/lnm/**`, `/webhooks/paystack-platform`), health, platform-owner console.

## Automation (billing tick ~15 min)

`PlatformLifecycleService.runLifecycleTick` (also **Platform → Billing → Run lifecycle**):

1. Apply deferred plan downgrades  
2. Mark open invoices past `due_at` → `overdue`; tenants `active` → `past_due`  
3. Suspend after `suspend_after_days` overdue (default 0 = next tick); set `scheduled_purge_at = now + grace`  
4. Mark `purge_scheduled` when purge time hits; email final notice  
5. Hard-purge due tenants (revoke sessions, `DELETE` tenant — cascades)  
6. From the 1st of the month (Nairobi): one invoice per ISP for last month, see below  

Dunning rules (email/SMS) remain on **Platform → Billing**.

### Month-end invoices (S10)

- Created as **drafts** while *Wait for my approval each month* is on (the default). The ISP can't see or pay a draft; the 7 days to pay start when it is sent. Platform → Billing lists them with how each amount was worked out: change, cancel or send them together.
- A month on free trial isn't billed. An ISP that joined or left its trial mid-month pays a flat fee only for the days after.
- An ISP is invoiced once per month, even if two workers run at once. An invoice someone cancelled stays cancelled unless you press *Create last month's invoices*.
- If another invoice already covers part of the month, the new one is always a draft, with a warning.

### Limits and features (S10)

`platform_plans` holds limits (active subscribers, routers, staff, sites) and `feature_keys`. Exceptions per ISP are in `tenants.entitlement_overrides` (Platform → the ISP → *Limits and features*).

- A limit only stops **adding**. Payments, renewals and reconnects are never blocked, and losing a feature never switches off what customers already use.
- From 10 upwards there is 10% of slack; smaller limits are exact. The owner gets one email when a limit is nearly full.
- Free trial: every feature, up to `TRIAL_SUBSCRIBER_CAP` (50) active subscribers.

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
| ISP staff | `GET/POST /saas-billing/**` (summary, claim, STK, plan change, SMS); plan start `GET plan/:tier/quote`, `POST plan/:tier/checkout\|stk\|claim`; follow a payment `GET payments/:id`, reconcile `POST payments/:id/claim` |
| Platform | `GET/PUT /platform/receiving`, `GET/POST /platform/payments/:id/approve\|reject`, `POST /platform/billing/lifecycle/run`, invoices mark-paid |
| Webhook | `POST /webhooks/lnm/platform/stk/:token` |

## UI

- **Admin → Billing → Plan & payments** (`/admin/billing`) — start a plan, pay bills (M-Pesa prompt, Paystack, or Paybill/Till/bank + code), change plan, receipts  
- **Admin → Billing → SMS credits** (`/admin/billing/sms`) — top up by amount, recent top-ups  
- **Platform → Receiving** — Till/bank + grace  
- **Platform → Billing** — invoices, claims queue, lifecycle run  
- **Platform → Plans / Messaging** — catalogue + manual SMS grant  

## ENV (optional)

Prefer DB receiving config. Optional fallback for STK consumer key/secret:

- `MPESA_PLATFORM_CONSUMER_KEY` / `MPESA_PLATFORM_CONSUMER_SECRET` when credential mode = `platform_app`  
- Passkey always stored encrypted in DB  
- `API_PUBLIC_URL` for STK callback URL  

## Test plan (happy path)

1. Platform → Receiving: enable Till, set shortcode, instructions (or STK + passkey). Set grace 14.  
2. Platform → Plans: confirm Starter price.  
3. Platform → Billing: generate / create invoice for a trial/active tenant.  
4. Admin → Billing (as ISP): see invoice + Till instructions; submit claim **or** STK.  
5. Platform → Billing: approve claim (or wait for STK callback) → tenant `active`, `billing_period_end` set.  
6. Admin → Billing: buy SMS credits (claim/STK) → approve → balance rises.  
7. **Suspend loop:** set invoice overdue (or run lifecycle after due) → `past_due` → `suspended` → admin locked except Billing; subscriber login fails with ISP suspended message.  
8. Pay during grace → restore `active`, clear `scheduled_purge_at`.  
9. Or let grace expire → `purge_scheduled` → lifecycle hard-deletes (irreversible — use a throwaway tenant).  

## Related

- [PRICING_UNIT_ECONOMICS.md](./PRICING_UNIT_ECONOMICS.md)  
- [COMMS.md](./COMMS.md) — SMS prepaid ledger  
- [MPESA.md](./MPESA.md) — subscriber collection (separate from this flow)  

## Deleting an ISP

`purgeDueTenants` deletes in one statement on the maintenance connection (15-minute limit). Every foreign key to customers, payments, invoices and similar has its own index (migration 0031): an ISP with 700 customers and 11,200 sessions takes about 7 seconds.

When more than one in five active customers would be cut off at once, disconnections pause and the ISP owner gets an email, once a day while it lasts. Hour and hotspot packages are not counted and end as normal.
