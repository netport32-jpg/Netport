# NetPort — Full System Report

**Audience:** Product owner  
**Date:** 23 November 2026  
**Scope:** Kenya ISP SaaS (white-label portal, M-Pesa, MikroTik care)  
**Sources:** Four completed audits (auth/messaging, product/UX, security/DB/CI, env/cost/AI) synthesised into one decision set.  
**Companion dashboard:** [NetPort System Report](file:///C:/Users/Admin/.cursor/projects/c-Users-Admin-Desktop-customer-care-collective-main/canvases/netport-system-report.canvas.tsx) — open beside chat for scorecard / blockers / phases.

---

## 1. Executive verdict

**NetPort is a strong white-glove pilot product and is not yet an unattended paying SaaS.** Core care loops — branded subscriber portal, STK/Paybill payments to the ISP’s shortcode, tickets, staff RBAC, platform tenancy and SaaS invoices, campaigns/vouchers/referrals, SMS via Africa’s Talking — are wired UI → API → DB. This is not a mock SPA. Design is Kenya-specific (Lake & Signal) and pilot-credible.

**What blocks charging real money as a market product** is operational readiness, not feature theatre: no CI gate, Render runtime DB role not split to `NOBYPASSRLS`, no outbound ops/security/SMS-credit paging, OTP response leaks that enumerate accounts, encryption AAD documented but not implemented, backups/PITR not blueprinted, and SMS prepaid metering still documentation-only. Product UX is ~80% wired; unattended GTM readiness is ~55%.

**Decisive stance for the next 6–8 weeks:** (1) ship **password-first** subscriber login with OTP optional and off by default; (2) implement **prepaid ISP messaging credits** before any billable SMS leaves the platform; (3) close the **security/ops gate** (CI, DB roles, alerts, OTP privacy, AAD, backups); (4) **defer AI** until billing and access are trusted. Run 1–3 design-partner ISPs with white-glove onboarding; do not sell self-serve go-live until customer day-2 admin UI and custom-domain TLS automation catch up.

---

## 2. Final product decisions

These are locked product calls — not a menu of options.

### 2.1 Auth

| Decision | Call |
| --- | --- |
| **Default subscriber login** | **Password-first** (identifier + password). Same JWT/session model as today. |
| **OTP** | Tenant toggle, **off by default**. Use for passwordless (if ISP opts in) and SMS set-password / reset when no email. |
| **Why** | Kenya ISPs reject surprise SMS bills. Password is ~KES 0 after one set-password event. Staff/platform already prove Argon2id + lockout + invites. |
| **Not the product** | OTP-only forever. Do not require email for every subscriber (many KE customers are phone-only). |
| **Identifiers (defaults on)** | Phone (required on customer row), email if present, account number (lookup → resolve to phone/email for messaging). ISP can disable any of the three in Settings. |
| **Delivery channel for OTP/reset** | Preferred contact on the **matched** customer (email if allowed and present; else SMS) — not “whatever shape the user typed.” |
| **Anti-enumeration** | OTP already does **not** send for unknown accounts. Fix UX/API leaks: identical responses (no `destinationHint` existence signal), no `OTP_DELIVERY_FAILED` that proves existence, same verify error (`OTP_INVALID`), optional ~200–400 ms delay on miss. Stop “always sent” copy. |
| **Password reset** | Prefer email magic link (platform SMTP, not ISP SMS credits). No email → SMS set-password link, debit credits; block with clear admin alert at zero balance. |
| **Staff / platform** | Keep as-is — solid (invites, RBAC, lockout, silent forgot). Add post-invite **role reassign UI**. Wire Turnstile in production when abuse appears. |
| **Fake UI** | Hide/fix subscriber Profile “Login password” until real subscriber password APIs ship. |

### 2.2 Messaging credits

| Decision | Call |
| --- | --- |
| **Model** | Platform buys AT wholesale → sells **prepaid SMS credits** to ISPs. Debit **before** enqueue/send. No billable send at zero. |
| **Pricing** | Flat **KES 1.00–1.20 / segment** (~160 GSM-7 chars), aligned with `COMMS.md`. |
| **Debits ISP wallet** | Marketing/broadcasts, lifecycle SMS (renewal/suspend/tickets), OTP / SMS password reset. |
| **Does not debit** | In-app notifications; staff invite/verify/reset **email** (platform); platform dunning to ISP owner. |
| **Defaults** | `enableSmsRenewals` → **false** for new tenants until wallet funded. |
| **BYO AT** | Advanced-only; v1: delivery logs, **no** platform debit. Prefer platform path for pilot fraud visibility. |
| **Low balance** | Threshold (e.g. 100 segments); email owner + admin banner; hard-block marketing at 0. |
| **Delivery logs** | Persist every outbound attempt (tenant, class, masked to, segments, status, provider id, error, related ids). |
| **Do not confuse** | `customer_credits` = subscriber M-Pesa/service wallet. ISP SMS wallet is a **new** ledger. |

### 2.3 Identifiers & tenancy

| Actor | How tenant is known | Credentials |
| --- | --- | --- |
| Subscriber | Subdomain or custom domain (never types a workspace slug) | Password (default); OTP optional |
| ISP staff | Tenant host or workspace slug on `/auth/staff` | Email + password; invite magic link |
| Platform owner | `/auth/platform` | Email + password; bootstrap CLI |

### 2.4 AI

**None today. Defer until billing and access are trusted.** See §10. Do not pitch “AI-powered” to ISPs — pitch reconnect in 30 seconds and a portal customers trust.

### 2.5 Pricing (SaaS → ISP)

Primary: **KES ~25 / active subscriber / month** (+ SMS prepaid overage). Flat monthly OK for tiny estates. **Avoid % of collections** as the headline pilot model (CBK/NPS optics + ISP rejection). Subscriber M-Pesa settles **100% to ISP Paybill/Till**.

---

## 3. How we go about it — phased plan

Ordered for efficiency: stop leaks → password auth → credits → ops gate → polish → scale.

### Phase 0 — Stop the bleeding (≤1 week)

- Uniform OTP responses; remove `destinationHint` / delivery existence leaks; honest login/verify copy.
- Default `enableSmsRenewals` → `false` for new tenants.
- Hide fake subscriber password UI.
- Start CI skeleton (typecheck + lint + frontend build) even if e2e lands in Phase 0.5.

**Touch:** `auth.service.ts`, `LoginPage` / `VerifyOtpPage`, `tenancy` defaults, `ProfilePage`, `.github/workflows`.

### Phase 0.5 — Charge-blocking security (parallel, 1–2 weeks)

Must complete before taking paying customer data seriously:

1. GitHub Actions: typecheck, lint, backend e2e, frontend build/test; block deploy on fail.
2. Render: `netport_app` **NOBYPASSRLS** + `MIGRATION_DATABASE_URL` owner; verify boot assertion.
3. Outbound alerts: security bursts, API/worker down, STK/reconcile spikes, AT/credit low (even before full ledger — at least AT balance / health).
4. Encryption AAD (tenant id) — or correct `SECURITY.md` if accepting the threat model (prefer implement AAD).
5. Backups/PITR + one restore drill; object-store nightly dump.
6. Production Turnstile for staff/platform; set or document `MPESA_CALLBACK_IP_ALLOWLIST`.

### Phase 1 — Password login + auth settings (1–2 weeks)

- Schema: `customers.password_hash`, lockout fields, `tenant_settings.auth` jsonb.
- APIs: subscriber login, set-password, forgot/reset for `principal: 'subscriber'`.
- UI: password form default; “Use one-time code” only if `otpLogin`; Admin → Authentication; real Profile change-password.
- Staff role reassign UI (`PATCH /staff/:id` already exists).

### Phase 2 — Messaging credits ledger (2–3 weeks)

- Schema: `tenant_message_balances`, `tenant_message_ledger`, `message_delivery_logs`; platform top-up (M-Pesa or manual credit).
- Gate: `MessagingCreditsService.reserveAndSend` from send/queue/broadcast/OTP paths; GSM-7/UCS-2 segment counter.
- UI: Admin balance / recharge / banner / delivery log; Platform price + credit/debit + usage.
- Update `COMMS.md` and Starter copy in `pricing.ts`.

### Phase 3 — Day-2 ops & white-label honesty (2–3 weeks)

- Admin UI for plan change, credit adjust, customer delete; **record manual payment** button.
- Custom domain: automate Vercel Domains/TLS or document white-glove as the product (don’t overpromise).
- Show conditional offers clearly on PaymentSheet; campaign analytics UI if selling growth.
- PWA install banner inside `/app`; optional AT DLR webhook → delivery status.
- SaaS month-end invoice cron (or scheduled job) once manual generate is trusted.

### Phase 4 — Later (after 3–5 paying pilots)

- WhatsApp Cloud utility templates; NAS fleet / Netwatch outage → notify; Fly `jnb` latency move; optional staff-only AI assist (triage + SMS draft, human approve).
- RADIUS / eTIMS / native apps remain out of core pitch until care + money path dominate competitors.

---

## 4. End-to-end system health scorecard

| Surface | Wiring | UX quality | Verdict |
| --- | --- | --- | --- |
| **Subscriber (`/app`)** | Done | Good (mobile-first) | Pilot-ready. Password UI is a lie until Phase 1. |
| **ISP admin (`/admin`)** | Done | Good–fair (dense) | Ops-capable. Gaps: plan/credit/delete UI, manual payment button, staff role edit. |
| **Staff invites + roles** | Done (one hole) | Good | Invite → magic link → password → RBAC works. **Cannot reassign roles after hire in UI.** |
| **Platform owner (`/platform`)** | Done | Good | Tenants, plans, invoices, dunning, security console. SaaS invoice = manual generate (no cron). |
| **Marketing** (campaigns, vouchers, referrals, broadcasts, templates) | Done / Partial offers | Good | Offers apply server-side but weak at pay-time visibility. WA = `wa.me` only. |
| **Support** (tickets, feedback) | Done | Good | Smart queues; legacy tickets stub is dead code — ignore. |
| **Payments** | Done | Good | STK, instructions+claim, C2B, suspense, statement import, maker-checker. Mock Daraja forbidden in prod. |
| **White-label** | Subdomain Done; custom Partial | Good | CNAME verify in-app; **TLS attach still manual on Vercel.** |
| **Routers / Wi‑Fi** | Partial | Fair | UI + queue ready; needs VPN hub. Fleet health = Phase 2+. |
| **Comms metering** | Missing (docs only) | — | Blocks honest SMS GTM. |
| **Overall** | ~**80%** wired | ~**70%** polish | ~**55%** unattended GTM |

**Ship 1–3 ISPs?** Yes, white-glove.  
**Ship unattended marketplace?** No.

---

## 5. Design & interfaces honesty

| Surface | Assessment |
| --- | --- |
| **Subscriber** | Strongest surface: big targets, one job per screen, skeletons / empty / retry, branded portal. Feels like the ISP’s app. |
| **Admin** | Dense, permission-aware, Kenya-specific (Paybill, suspense, M-Pesa codes). Workable for CS/ops — not “pretty SaaS.” |
| **Platform** | Clear owner console. |
| **Marketing apex** | Intentional design system (Geist/Fraunces, Lake & Signal) — not generic purple AI sludge. |
| **Misleading today** | Profile password form; customer credit/plan read-only while APIs exist; router UI can look “live” without `VPN_RELAY_URL`. |

**Pilot demos:** Script Daraja + SMS sender + optional hub; demarket WhatsApp Cloud, auto-outage, and one-click custom TLS until true.

---

## 6. Security, database, alerting, CI/CD

### Already strong

- Argon2id, refresh rotation + reuse revoke, staff/platform lockout, captcha hook.
- FORCE RLS + `app.tenant_id`; JWT `tid` authority; boot refuses bypassing roles in prod (when role is correct).
- Helmet, CORS allowlist, Zod, Redis throttling, request IDs.
- Money: ISP Paybill settlement; AES-256-GCM for secrets; no bank login/PAN; maker-checker refunds; idempotency.
- XSS-aware embed (`textContent`); frontend CSP; real e2e suites with isolated Postgres.
- Prod forbids console SMS/email and mock M-Pesa.

### Must-fix before paying customers

| # | Issue | Why it blocks charging |
| --- | --- | --- |
| 1 | **No GitHub Actions / CI** | Auto-deploy without a green gate is reckless for money systems. |
| 2 | **Render single DB URL** | Blueprint doesn’t provision `NOBYPASSRLS` app role + migrate owner URL. RLS becomes paper or boot fails. |
| 3 | **No outbound alerting** | `/platform/security` only — no pager for lockouts, worker death, STK spikes, SMS credit. |
| 4 | **OTP enumeration** | `destinationHint` / delivery errors / rate limits differ for existing accounts. |
| 5 | **AAD not implemented** | Docs claim tenant AAD; `encryptSecret` lacks `setAAD`. |
| 6 | **Backups / PITR** | Research wants them; live `render.yaml` does not. Paying ISPs need restore drills. |
| 7 | **Webhook allowlist empty** | Token-in-URL is primary; document residual risk or set Safaricom IPs. |

### Database

Migrations `0000`–`0006`, solid tenant indexes, migrate-on-deploy. Fix production role split; refresh `SCHEMA.md` drift (`custom_domains`, `message_templates`).

### Alerting matrix

| Signal | Today | Target |
| --- | --- | --- |
| Security events | Log + platform UI | Email/SMS/pager on bursts |
| Low SMS / AT balance | Missing | Threshold + daily digest |
| Payment pipeline | Subscriber templates | Ops pager on spike |
| Health | `/health`, `/ready` | External uptime (Better Stack / UptimeRobot) |

### CI/CD

| Piece | Status |
| --- | --- |
| GitHub Actions | **Absent** |
| Vercel SPA + CSP | OK |
| Render web + worker + Redis `noeviction` | Blueprint solid on paper |
| Nightly backup cron | Research only |

---

## 7. Market readiness & what blocks charging

| Question | Answer |
| --- | --- |
| Wired end-to-end for core care? | **Yes** |
| Interfaces market-ready? | **Pilot / white-glove yes; self-serve storefront no** |
| Charge design partners with signed risk acceptance? | **Only after Phase 0.5** (CI, roles, alerts, OTP privacy, AAD, backups) |
| Unattended paid GTM? | **No** until Phase 1–3 + white-label TLS story |

**Hard blockers to “we take your money as a normal SaaS”:**

1. Operational security gate (CI, DB roles, alerts, OTP, AAD, backups).  
2. Prepaid SMS ledger (or you eat AT bills and ISPs get surprise invoices).  
3. Subscriber password product (or you keep burning SMS and shipping a fake Profile UI).  
4. Customer day-2 admin actions + manual payment (staff cannot run the ISP alone).  
5. Honest sales scope: no WhatsApp Cloud / auto-outage / one-click custom TLS until built.

**Competitive frame:** Beat local KE billers on care + M-Pesa honesty; do not claim Splynx RADIUS/ACS breadth on day one. Pilot offer: **90 days free up to ~500 subs** for feedback + case study is still valid.

---

## 8. Technical GTM cost breakdown (KES + USD)

**FX assumption:** USD 1 ≈ KES 130 (Nov 2026). SMS is pass-through/markup — not fixed platform burn.

### Monthly platform burn (pilot, 5–20 ISPs)

| Line item | USD/mo | ≈ KES/mo |
| --- | ---: | ---: |
| Render Pro workspace | 25 | 3,250 |
| API `0.5c-512mb` | 7 | 910 |
| Worker `0.5c-512mb` | 7 | 910 |
| Postgres ~`0.5c-1g` + storage | ~22 | ~2,860 |
| Key Value 256 MB `noeviction` | 10 | 1,300 |
| Vercel Pro (1 seat) | 20 | 2,600 |
| VPN hub VPS | 6–15 | 780–1,950 |
| Object storage backups | 1–3 | 130–390 |
| Email (Resend free → light) | 0–20 | 0–2,600 |
| Monitoring | 0–10 | 0–1,300 |
| **Platform subtotal** | **≈ 98–139** | **≈ 12,700–18,100** |

**Working target for planning:** **KES 13–18k/mo** platform.

### SMS (variable)

| Wholesale (AT Safaricom basic) | Resale to ISP |
| --- | --- |
| ≈ KES 0.80 / SMS | KES 1.00–1.20 / segment |

Illustrative: 10 ISPs × 350 actives × 5 SMS ≈ 17.5k segments → ~KES 14k wholesale / ~KES 19k ISP bill.

### One-time setup

| Item | KES | ≈ USD |
| --- | ---: | ---: |
| `.co.ke` domain | 250–1,500 | 2–12 |
| AT Sender ID Safaricom+Airtel | **14,100** | ~108 |
| Daraja go-live paperwork | 0 API fee | 0 (ISP tariffs still apply) |
| Hub / WireGuard labour | eng days | — |

### Scale (post ~20 paying ISPs)

Platform often **USD 160–250/mo** (≈ KES 21–32.5k) before SMS — larger API/DB/KV, HA, bigger hub.

### Unit economics reminder

At KES 25/sub and ~KES 15–40k fixed: ~1,000 actives ≈ break-even; 2,000+ profitable if SMS is prepaid markup and support stays controlled. Early pilots = intentional burn.

**Do not** put Daraja callbacks on a sleeping Free tier. **Do not** host WireGuard on Render/Vercel.

---

## 9. Complete `.env` configuration guide

**Rules**

- Backend vars validated at boot (`backend/src/config/env.ts`) — bad config exits.
- Only `VITE_*` reach the browser. Never put secrets in frontend env.
- Production: Render env group (`sync: false` for secrets) + Vercel project env for `VITE_*`.
- Local: copy `backend/.env.example` → `backend/.env`, root `.env.example` → `.env.local`.

**Legend:** **R** = required for that environment · **O** = optional · **Prod-forbid** = blocked in production

### 9.1 Frontend (Vercel / Vite)

| Variable | Why it matters | Where to get / set |
| --- | --- | --- |
| `VITE_API_URL` | Browser calls this API origin | Render custom domain, e.g. `https://api.netport.co.ke`. Rebuild after change. |
| `VITE_TENANT_BASE_DOMAIN` | Builds `<slug>.domain` portals | Your brand domain (`netport.co.ke`). Empty locally. |
| `VITE_DEV_TENANT_SLUG` | Local default tenant | Engineers only. **Never** in production builds. |
| `VITE_API_BASE_URL` | Legacy alias | Prefer `VITE_API_URL`. |
| `VITE_TENANT_SLUG` | PWA packaging hint | Optional branding; not in example. |

### 9.2 Runtime / URLs / cookies

| Variable | Why | Where |
| --- | --- | --- |
| `NODE_ENV` | Mode gates | Host: `production` on Render |
| `PORT` | Listen port | Host-provided |
| `LOG_LEVEL` | Pino verbosity | Ops; keep `info`/`warn` in prod |
| `TRUST_PROXY` | Client IP behind proxy | Render = `1` |
| `PUBLIC_APP_URL` | Email/invite links | SPA URL |
| `API_PUBLIC_URL` | **Daraja callbacks must hit this** — never Vercel | Render API domain |
| `CORS_ORIGINS` | SPA allowlist | Apex + www + app origins |
| `CORS_ALLOW_TENANT_SUBDOMAINS` | Allow `https://<slug>.<base>` | Keep `true` for wildcard portals |
| `CORS_ALLOW_CUSTOM_DOMAINS` | Verified ISP custom hosts | Keep `true` when selling custom domains |
| `COOKIE_SECURE` | Secure cookies | **Must be `true` in production** |
| `COOKIE_SAMESITE` | Cookie policy | `lax` default; `none` needs Secure |
| `COOKIE_DOMAIN` | Cookie Domain | **Leave empty** (host-only) |
| `RUN_WORKERS_IN_WEB` | BullMQ in web process | Local `true`; Render web **`false`** + separate worker |

### 9.3 Auth / secrets

| Variable | Why | Where |
| --- | --- | --- |
| `JWT_ACCESS_SECRET` | Sign access JWTs (≥32 chars) | Generate: `node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"` or Render `generateValue` |
| `JWT_ACCESS_TTL_SECONDS` | Access TTL | Default `900` |
| `REFRESH_TOKEN_TTL_DAYS` | Refresh lifetime | Default `30` |
| `TOKEN_HASH_SECRET` | Hash refresh/OTP at rest | Separate random secret |
| `DATA_ENCRYPTION_KEY` | AES-256-GCM for Daraja/AT/router secrets (32 bytes base64) | `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"` — **backup offline**; loss = unreadable credentials |
| `DATA_ENCRYPTION_KEY_PREVIOUS` | Rotation | Set old key while rotating |
| `OTP_TTL_SECONDS` / `OTP_MAX_ATTEMPTS` / `OTP_RESEND_COOLDOWN_SECONDS` / `OTP_MAX_SENDS_PER_HOUR` | OTP cost + abuse | Defaults 300 / 5 / 45 / 5 |
| `CAPTCHA_PROVIDER` | Staff/platform abuse | `none` \| `turnstile` — enable in prod under load |
| `CAPTCHA_SECRET` / `CAPTCHA_SITE_KEY` | Turnstile | [Cloudflare Turnstile](https://developers.cloudflare.com/turnstile/) dashboard |
| `NETPORT_OWNER_PASSWORD` / `EMAIL` / `NAME` | Bootstrap owner | CLI only (`bootstrap:owner`) — not boot schema |

### 9.4 Database / Redis

| Variable | Why | Where |
| --- | --- | --- |
| `DATABASE_URL` | Runtime Postgres | Role **MUST be NOSUPERUSER NOBYPASSRLS**. Local compose `netport_app`; production must match — not owner. |
| `MIGRATION_DATABASE_URL` | Migrations / bootstrap | Owner role; `db:migrate` / `bootstrap:owner` |
| `DATABASE_SSL` | SSL to Postgres | Internal Render often `false`; external URL often `true` |
| `DATABASE_POOL_MAX` | Pool size | Default `10` |
| `REDIS_URL` | BullMQ + rate limits | Compose / Render Key Value; **`maxmemory-policy=noeviction`** |

### 9.5 SMS / Email

| Variable | Why | Where |
| --- | --- | --- |
| `SMS_PROVIDER` | `console` \| `africastalking` | **console Prod-forbid**. AT: [Africa’s Talking](https://account.africastalking.com/) |
| `AT_USERNAME` / `AT_API_KEY` / `AT_SENDER_ID` | Platform SMS | AT dashboard + telco sender registration (~KES 14,100 Safaricom+Airtel) |
| `AT_SANDBOX` | Sandbox API host | Dev only |
| `EMAIL_PROVIDER` | `console` \| `smtp` | **console Prod-forbid** |
| `SMTP_*` / `EMAIL_FROM` | Invites, resets, alerts, dunning | Platform SMTP only (not AT). Recommend Resend / SES; verify sending domain |

### 9.6 M-Pesa (Daraja)

| Variable | Why | Where |
| --- | --- | --- |
| `MPESA_ENV` | `sandbox` \| `production` | [Safaricom Developer](https://developer.safaricom.co.ke/) |
| `MPESA_DRIVER` | `mock` \| `daraja` | **mock Prod-forbid**; Render = `daraja` |
| `MPESA_PLATFORM_CONSUMER_KEY` / `SECRET` | Optional platform Daraja app | Safaricom portal — most ISPs use encrypted per-tenant creds in DB |
| `MPESA_CALLBACK_IP_ALLOWLIST` | Safaricom source IPs | Ops; empty = accept + log |
| `MPESA_HTTP_TIMEOUT_MS` | Outbound timeout | Default `20000` |

Tenant Paybill/Till credentials live **encrypted in DB**, not as global env.

### 9.7 Storage / network control

| Variable | Why | Where |
| --- | --- | --- |
| `UPLOAD_DIR` | Local logos | Dev disk; ignored if S3 set |
| `S3_BUCKET` / `S3_REGION` / `S3_ENDPOINT` / `S3_ACCESS_KEY_ID` / `S3_SECRET_ACCESS_KEY` / `S3_PUBLIC_BASE_URL` | Object storage for logos | R2 / S3 / DO Spaces — in `env.ts`, often missing from `.env.example` |
| `ROUTER_HTTP_TIMEOUT_MS` / `ROUTER_TLS_REJECT_UNAUTHORIZED` | Router HTTP | Only relax TLS in lab |
| `VPN_RELAY_URL` / `VPN_RELAY_TOKEN` | Live MikroTik/TR-069 via hub | Separate VPS HTTPS — **required for live control**; Render cannot host TUN |
| `GENIEACS_URL` / `USERNAME` / `PASSWORD` | TR-069 ACS | Hub-internal; never public NBI |

### 9.8 Tenancy / product gates

| Variable | Why | Where |
| --- | --- | --- |
| `TENANT_BASE_DOMAIN` | Host → tenant resolution | e.g. `netport.co.ke` |
| `CUSTOM_DOMAIN_CNAME_TARGET` | Shown to ISPs | Usually `cname.vercel-dns.com` |
| `SIGNUP_ENABLED` | Self-serve ISP signup | Close when overloaded |
| `TRIAL_DAYS` | Provision trial | Default `14`; pilots may use 90-day deals in sales |

### 9.9 Feature flags (not all env)

**Env-level:** `SIGNUP_ENABLED`, `TRIAL_DAYS`, `CAPTCHA_PROVIDER`, provider drivers, `RUN_WORKERS_IN_WEB`.

**Per-tenant DB (`tenant_settings.features`):** `routerSelfService`, `referrals`, `campaigns` — patched via APIs, not env.

### 9.10 Observability

| Piece | Status |
| --- | --- |
| `LOG_LEVEL` | Structured logs only |
| Sentry / Datadog env | **Not in validated schema** — budget separately |
| Health | `GET /health`, `GET /ready` |

### 9.11 Source map

| Source | Role |
| --- | --- |
| `backend/.env.example` | Canonical backend inventory |
| Root `.env.example` | Frontend `VITE_*` |
| `backend/src/config/env.ts` | Ground-truth validation (+ S3/UPLOAD) |
| `render.yaml` | Prod wiring + secret stubs |
| `vercel.json` | Build/headers — no secrets |
| `docker-compose.yml` | Local Postgres/Redis |

---

## 10. AI recommendation

**Ship NetPort without AI for the Kenya ISP pilot.**

| Horizon | Advice |
| --- | --- |
| **Now** | No LLM spend. Differentiate on Daraja reliability, branded portal, MikroTik/VPN reconnect. |
| **Later (3–5 paying pilots)** | Optional **staff-only** assist: ticket triage + SMS draft with mandatory human send. Meter as add-on COGS. |
| **Avoid early** | Autosuspend from AI, autonomous refunds, unsupervised subscriber chatbot. |

**Why wait:** Even light LLM usage can burn USD 20–100+/mo and erase KES 25/sub margin; ODPC/PII risk; ISPs buy reconnect, not “AI-powered.” Codebase today has zero OpenAI/Anthropic integrations — keep it that way until the money path is boringly reliable.

---

## 11. Priority backlog

### Must (before / with first paying money)

1. CI pipeline (typecheck, lint, e2e, frontend build) — block deploy.  
2. Render `NOBYPASSRLS` app role + migration owner URL.  
3. Outbound alerts (security, health, payments, SMS/AT).  
4. Close OTP enumeration + fake-sent UX.  
5. Encryption AAD (tenant id) + backup/PITR + restore drill.  
6. Subscriber **password-first** auth + real Profile password.  
7. Prepaid messaging credits + debit-before-send + delivery logs.  
8. Default SMS renewals **off**; low-balance banner.  
9. Production Turnstile + document/set M-Pesa callback allowlist.  
10. Admin: manual payment button; plan change / credit adjust UI.

### Should (pilot quality / demos)

1. Staff role reassign after invite.  
2. Honest offer line on PaymentSheet.  
3. Custom domain TLS automation **or** explicit white-glove SOP.  
4. VPN hub runbook + fail-soft router UI when relay unset.  
5. PWA banner inside `/app`.  
6. Platform messaging usage console; AT DLR → delivery status.  
7. SaaS invoice month-end job.  
8. Refresh `SCHEMA.md`; remove dead legacy tickets page from mental model.  
9. Captcha token wired from SPA when Turnstile on.  
10. Campaign analytics UI if growth is sold.

### Later

1. WhatsApp Cloud API templates.  
2. NAS Netwatch / fleet outage → notify.  
3. Fly Johannesburg API for latency.  
4. Staff AI assist (triage + draft).  
5. RADIUS / eTIMS / native apps / full NMS parity with Splynx.  
6. BYO SMS beyond AT Advanced; % collections only with counsel.  
7. Cloudflare WAF hardening; load-test 10k–50k subs/tenant.

---

## Appendix — One-line stances

| Topic | Stance |
| --- | --- |
| Subscriber login | Password first; OTP optional off-by-default |
| SMS | Prepaid platform credits; debit before send |
| Money | ISP Paybill 100%; SaaS invoice separate; ~KES 25/sub |
| AI | Not now |
| Market | White-glove pilot yes; unattended GTM no |
| Burn | ≈ KES 13–18k/mo platform + SMS pass-through |
| Charge when | Phase 0.5 security gate + password + SMS ledger + day-2 admin |

---

*End of report. Primary deliverable path: `docs/FULL_SYSTEM_REPORT.md`.*
