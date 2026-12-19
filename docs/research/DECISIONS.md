# NetPort — Build Decisions (follow these)

_Source research: MPESA_DARAJA.md, ROUTER_CONTROL.md, ISP_FEATURES.md, COMPLIANCE_KENYA.md, DEPLOYMENT_VERCEL_RENDER.md (23 Nov 2026). Items marked **(changes owner assumption)** refine or contradict an earlier decision._

## Payments (M-Pesa)

| # | Decision | Rationale |
| --- | --- | --- |
| P1 | **Each ISP brings its own Daraja production app** (go-live done in the ISP's own Daraja account); NetPort stores Consumer Key/Secret/Passkey (+ optional initiator) AES-256-GCM-encrypted with tenantId as AAD. | Keeps funds and the payment relationship with the ISP; one live app per shortcode; strongest CBK-perimeter position. |
| P2 | **One OAuth token per tenant**, cached in Redis (`daraja:token:{tenantId}`) behind a mint lock, TTL `expires_in − 300 s`, refresh-once on "Invalid Access Token". | Each new token invalidates the previous one for that app. |
| P3 | STK Push: Paybill → `CustomerPayBillOnline`, `BusinessShortCode=PartyB=paybill`. Till → `CustomerBuyGoodsOnline`, `BusinessShortCode=Store/HO number`, `PartyB=till`. Tenant config stores both `storeNumber` and `tillNumber`. | A wrong pairing returns 2028; the passkey is tied to the go-live shortcode. |
| P4 | **Subscriber account numbers ≤10 chars, `[A-Z0-9]`, unique per tenant** (e.g. `A10234`); used as STK `AccountReference` and C2B `BillRefNumber`. | STK limit is 12 chars; C2B is 20; keeps prompts short. |
| P5 | **Never identify payers by phone from callbacks.** STK matches on stored `CheckoutRequestID`; Paybill C2B matches on normalised `BillRefNumber`; **Till C2B always goes to a suspense queue for staff approval** (no auto-allocation). **(changes owner assumption)** | MSISDN is masked since 24 Mar 2026; Till C2B has no account reference. |
| P6 | **Recommend Paybill over Till** in ISP onboarding copy; support Till with STK-first UX. | Paybill C2B is auto-matchable; Till C2B is not. |
| P7 | `payments` unique on `(tenant_id, mpesa_receipt)`; `payment_intents` unique on `(tenant_id, checkout_request_id)`; all ingestion paths upsert. | STK callback, C2B confirm, query, pull, statement, and manual entry can all describe the same payment. |
| P8 | Callback URLs: `https://api.netport.co.ke/v1/pay/cb/{kind}/{tenantId}/{secret}`. **No** `mpesa`, `safaricom`, `query`, `sql`, `cmd`, `exe` anywhere in the path. Handler: persist the raw event → enqueue → return 200 in under 200 ms. IP allowlist in log-only mode first, then enforce. | Safaricom URL rules; callbacks are unsigned and never retried. |
| P9 | **Reconciliation is mandatory**: STK Query sweeper at 45 s / 2 m / 5 m / 15 m, then `unknown`; optional Pull Transactions (48 h) hourly; **M-Pesa statement CSV import at launch**; daily three-way diff. | Daraja discards undelivered callbacks. |
| P10 | C2B `ResponseType: "Completed"`; **external validation OFF** at launch. | A NetPort outage must never block subscriber payments; partial payments become credit anyway. |
| P11 | **C2B cut-over runbook** for ISPs migrating from another biller: confirm existing registered URLs, schedule deletion (two Org-portal approvals), register NetPort's URLs, and run a statement import for the gap. **(changes owner assumption)** | Production C2B URLs are one per shortcode; registering ours breaks the old system. |
| P12 | Manual fallback: show Paybill/Till + account; subscriber submits the M-Pesa code (`^[A-Z0-9]{10}$`, unique per tenant) → staff approval → auto-confirmed later by statement import. Bank transfers: manual entry + bank statement upload. | Covers shortcodes not yet Daraja-linked and bank paybills that never reach the ISP's Daraja app. |
| P13 | **Credit, not wallet**: surplus/partial payments are "account credit with {ISP}". No cash-out, no transfers, no cross-ISP use, no "NetPort Wallet" wording. Reversals are ISP-staff-initiated only (2-person approval) or done on the Org portal. | Avoids stored-value/PSP characterisation. |
| P14 | Initiator APIs (Transaction Status, Reversal, Balance) are **optional per tenant**; warn 14 days before the 90-day API-operator password expiry. | Many small ISPs won't set up API operators; collections don't need them. |

## Network control

| # | Decision | Rationale |
| --- | --- | --- |
| N1 | **VPN hub on a separate VPS** (WireGuard for RouterOS v7; L2TP/IPsec or SSTP for v6) plus a small authenticated `router-gateway` (mTLS + HMAC). The Render worker calls the gateway; it never connects to routers directly. **(changes owner assumption: "everything on Render")** | Render has no inbound UDP or TUN; never expose RouterOS APIs to the internet. |
| N2 | Transport: **RouterOS v7 REST over `www-ssl`** restricted to the hub's tunnel IP; v6 via API-SSL 8729. Per-router API user with minimal policies. | REST is simple JSON; v6 has no REST. |
| N3 | **Suspend = set PPP profile `np-expired` (walled garden) + remove `/ppp/active`**; fallback is `disabled=true` + remove active. Restore = original profile + kick. Hotspot: disable user + remove `/ip/hotspot/active`. | A disabled secret does not drop live sessions; the walled garden reduces support calls. |
| N4 | **Desired-state + reconciler** model: billing writes `desired`; the `router-commands` queue converges; a reconciler runs every 5 min and on tunnel reconnect. Look up by `name`, never by cached `.id`. | Routers are often offline when payments land; `.id`s change. |
| N5 | Safety: concurrency 1 per router; ≤5 calls/s per router; **report-only mode for the first billing cycle** per tenant; blast-radius pause above 20% of subscribers; default grace 24–72 h; no suspensions 21:00–07:00 by default. | Prevents mass wrongful disconnects. |
| N6 | `ApplyResult = applied(verified) | queued | failed | unknown`; the UI shows only read-back-verified success. | "Router commands never fake success" (ARCHITECTURE.md §6.4). |
| N7 | **Wi-Fi change adapters**: `MikroTikRest` (detect `/interface/wifi` vs `/interface/wireless`), `MikroTikApiV6`, `GenieAcs`. TR-069 writes **exactly one** passphrase path chosen from a per-vendor/model map (Huawei `PreSharedKey.1.KeyPassphrase`, ZTE `WLANConfiguration.{i}.KeyPassphrase`, TP-Link `X_TP_PreSharedKey`, TR-181 `Device.WiFi.AccessPoint.{i}.Security.KeyPassphrase`). Validate 8–63 printable ASCII. A 202 from GenieACS shows as "Pending until router checks in". | Vendor paths differ; multi-path writes fail atomically; KeyPassphrase reads back empty. |
| N8 | GenieACS (when used) runs on the VPN hub; **NBI 7557 is never exposed** (no auth); CWMP is exposed over HTTPS with credentials. | Connection requests need reachability into ISP networks. |
| N9 | **API-direct first, RADIUS later** behind `NetworkAccessAdapter`. | One pasted script onboards faster; RADIUS is more robust at scale. |
| N10 | Onboarding: a generated per-router RouterOS script (tunnel, API user, `www-ssl` restriction, `np-expired` profile, walled garden), then **import subscribers from `/ppp/secret`**. | Migration from incumbents is the norm. |

## Product scope & pricing

| # | Decision | Rationale |
| --- | --- | --- |
| F1 | Launch (P0): M-Pesa auto-allocate/reconnect, prepaid expiry billing, PPPoE suspend/restore, router + CSV import, multi-router, SMS reminders/receipts/OTP, subscriber portal, manual payments + statement import, RBAC/audit, plans. | Parity items pilots won't switch without. |
| F2 | Fast-follow (P1): hotspot vouchers + captive STK (P0 for hotspot-heavy pilots), tickets/technician jobs, outage notifications, WhatsApp utility templates, Wi-Fi change, usage stats, PDF receipts, revenue dashboard. | Differentiation via customer care. |
| F3 | Later (P2): eTIMS via a certified integrator API, referral, RADIUS, ACS at scale, OLT, Ratiba auto-pay, accounting exports. | Heavy or non-blocking. |
| F4 | **Pricing**: KES 25/active PPPoE sub (20 above 500, 15 above 1,500) + 2.5% of NetPort-tracked hotspot revenue, min KES 1,000/mo, no self-serve setup fee; add-ons for SMS (KES 1.00), WhatsApp, ACS (KES 5/CPE), eTIMS (KES 3/invoice); pilots free for 90 days up to 500 subs. | Matches the KES 25 + 3% market anchor; slight hotspot undercut. |
| F5 | NetPort bills ISPs in KES through **its own Paybill** (STK to the ISP owner) and issues eTIMS invoices for its fees. | NetPort's own merchant and tax obligations. |

## Messaging & auth

| # | Decision | Rationale |
| --- | --- | --- |
| M1 | Subscriber login = **SMS OTP** via Africa's Talking on a NetPort-owned **transactional** sender ID. **Register Safaricom + Airtel now** (KES 14,100; 2–5 working days). WhatsApp-auth OTP comes later as a cheaper channel (USD 0.004 vs KES 0.80). | Critical path for login; WhatsApp is cheaper but needs Meta verification. |
| M2 | Staff = email + password (argon2, already in deps) + optional TOTP for owners/admins. | Owner decision; TOTP protects money-moving roles. |
| M3 | OTP: 6 digits, 5-min TTL, max 5 attempts, per-phone and per-IP throttles (Redis), GSM-7 text only. | Fraud/SMS-pumping cost control. |

## Compliance

| # | Decision | Rationale |
| --- | --- | --- |
| C1 | Register NetPort with ODPC (processor + controller) before the first paid pilot; click-through MSA + DPA (48-h breach notice to the ISP, sub-processor list, deletion on exit). | Pilots' due diligence; KDPA s.42/43. |
| C2 | Host in **EU (Frankfurt)** with a documented cross-border transfer register; no Kenyan localisation needed for ISP billing data. | KDPA s.48 + Reg 40–41; not a strategic-interest category. |
| C3 | Get a Kenyan fintech advocate's **written PSP-perimeter opinion** before scaling. | The NPS Act PSP definition covers data processors for payment users; KENEX ruling. |
| C4 | Receipts say "not a tax invoice" until eTIMS integration; tenant tax config: `vatRegistered`, `exciseApplicable` (**15%**, not 20%), service vs installation lines. | eTIMS applies to all businesses; excise is 15% since Finance Act 2023. |
| C5 | Collect at onboarding: KRA PIN, CA licence type/number/expiry, ODPC number, DPO contact. Warn, don't block. | ISP regulatory hygiene. |

## Infrastructure

| # | Decision | Rationale |
| --- | --- | --- |
| I1 | Render, all in `frankfurt`: `web` (API + all webhooks), `worker` (BullMQ only, `node dist/worker`), Postgres `0.5c-1g` pinned major version, Key Value `256mb` **`noeviction`** + journal-snapshot, `ipAllowList: []`. **No Free instances in any environment that receives callbacks.** | Free spin-down loses M-Pesa callbacks; BullMQ needs noeviction. |
| I2 | Migrations via `preDeployCommand: npm run db:migrate` on the API (add the script), with expand/contract migrations only. | Zero-downtime deploys; the worker overlaps old and new schema. |
| I3 | Scheduled work runs as **BullMQ job schedulers** in the worker; Render cron is used only for nightly `pg_dump` to R2/S3 (35-day retention). | Per-minute cron is costly; Postgres is the system of record. |
| I4 | `/health` = process + DB ping only; `/health/deep` for monitors. | Avoids restart loops when Daraja or routers are down. |
| I5 | Vercel **Pro**; `vercel.json` SPA rewrite + security headers; `VITE_*` vars only (no secrets); `*.netport.co.ke` wildcard via Vercel NS (or `_acme-challenge` NS delegation); host-only cookies. Optional `/api` → Render rewrite for ISP custom domains. | Hobby is non-commercial; wildcard certs need DNS-01. |
| I6 | Pilot budget ≈ **USD 100–130/mo** platform + SMS pass-through; upgrade the API to `1c-2g` ×2 instances before GA. | A single instance is a callback single point of failure. |
