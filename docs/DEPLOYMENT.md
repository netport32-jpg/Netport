# Deployment — Vercel + Render

Short checklist first: [GO_LIVE.md](./GO_LIVE.md). Run `npm run preflight:prod` after deploying.

## Topology

| Piece | Where | Notes |
| --- | --- | --- |
| Frontend (Vite SPA) | **Vercel** | `vercel.json` SPA rewrite + security headers |
| API web | **Render** `netport-api` | `npm run start:prod` → `dist/main` |
| Queue worker | **Render** `netport-worker` | `npm run start:worker` → `dist/worker` |
| Postgres 16 | Render | shared DB + `tenant_id` RLS |
| Redis (Key Value) | Render | `maxmemoryPolicy: noeviction` (BullMQ) |
| VPN hub / GenieACS | **Separate VPS** | `VPN_RELAY_URL` — Render cannot host TUN/WireGuard |

No Free Render instances where M-Pesa callbacks land (spin-down loses payments).

## Edge / DDoS (recommended)

Volumetric DDoS and bot floods are **not** solved inside Nest rate limits alone.

1. Put **Cloudflare** (or equivalent) in front of the **Vercel** apex/tenant hostnames and the **Render** API hostname (`api…`).
2. Keep Render/Vercel platform protections enabled.
3. Under login abuse, set `CAPTCHA_PROVIDER=turnstile` + `CAPTCHA_SECRET` / `CAPTCHA_SITE_KEY` (see [SECURITY_OPS.md](./SECURITY_OPS.md)).

App-level throttles (Redis) remain a soft second line for abusive clients that reach the origin.

## Blueprint

`render.yaml` defines web, worker, **backup cron**, postgres, keyvalue, shared env group, and:

```yaml
preDeployCommand: npm run db:migrate:prod
```

on the web service only (expand/contract migrations). Migrations use `MIGRATION_DATABASE_URL` (owner). Runtime `DATABASE_URL` must be the `netport_app` role.

## Database roles (Render)

Local docker already splits roles (`netport` owner + `netport_app` NOBYPASSRLS). Production must match:

1. Create the Render Postgres service (blueprint user `netport` / DB `netport`).
2. Connect as owner and run [`backend/scripts/create-app-role.sql`](../backend/scripts/create-app-role.sql) (set a strong password).
3. In the dashboard set:
   - `MIGRATION_DATABASE_URL` = Render **connectionString** (owner) — wired in blueprint via `fromDatabase`.
   - `DATABASE_URL` = `postgres://netport_app:<password>@<host>/netport` — **sync: false**; paste manually.
4. Deploy and confirm boot: `assertRuntimeRole` fails if the runtime role bypasses RLS.

## Backups / PITR

1. **Render PITR** — On a paid Postgres plan, enable point-in-time recovery in the Render dashboard (primary recovery path).
2. **Offsite dump cron** — Blueprint service `netport-backup` runs nightly (`0 2 * * *`) → `npm run backup:db` (`backend/scripts/backup-db.sh`).
   - If `S3_BUCKET` + `S3_ACCESS_KEY_ID` + `S3_SECRET_ACCESS_KEY` are set, uploads `db-backups/netport-*.dump`.
   - Without them it **fails in production**: the cron's disk is thrown away, so there would be no backup.
   - It reads through row security with `app.bypass_rls`, because Render's owner role is not a superuser, and refuses a dump with no ISPs in it.
   - Restore test: `pg_restore --no-owner --exit-on-error -d <scratch database> file.dump`, then compare row counts. Do it before the first paying ISP and every month.
3. Cron needs `pg_dump` (+ AWS CLI for S3). Not confirmed on Render's Node image: check the first run, and use a small Docker image with both tools if either is missing.

## M-Pesa callback IP allowlist

1. Obtain Safaricom Daraja callback egress IPs from Safaricom / your Go-Live pack.
2. Set `MPESA_CALLBACK_IP_ALLOWLIST` to a comma-separated list.
3. **Production recommendation:** always set this. When non-empty, non-matching IPs are **ignored** (fail closed; still HTTP 200 Accepted).
4. Empty = accept from any IP + warn in logs (pilot / sandbox only).

## Turnstile (staff / platform login)

1. Create a Cloudflare Turnstile widget; copy site key + secret.
2. Set `CAPTCHA_PROVIDER=turnstile`, `CAPTCHA_SECRET`, `CAPTCHA_SITE_KEY` on the API.
3. Optionally set `VITE_CAPTCHA_SITE_KEY` on Vercel (SPA also fetches `GET /auth/captcha`).

## Frontend env (Vercel)

```
VITE_API_URL=https://api.netport.co.ke
VITE_TENANT_BASE_DOMAIN=netport.co.ke
# Optional when CAPTCHA_PROVIDER=turnstile (else SPA uses GET /auth/captcha):
# VITE_CAPTCHA_SITE_KEY=...
```

No secrets in `VITE_*`. See [WHITELABEL.md](./WHITELABEL.md) for apex vs tenant subdomain vs custom domains on Vercel.

## Backend env

See `backend/.env.example`. Required in production:

- `DATABASE_URL` (runtime role **NOBYPASSRLS** / `netport_app`), `MIGRATION_DATABASE_URL` (owner, migrate only)
- `REDIS_URL`, `JWT_ACCESS_SECRET`, `TOKEN_HASH_SECRET`, `DATA_ENCRYPTION_KEY` (32-byte base64)
- `PUBLIC_APP_URL`, `API_PUBLIC_URL`, `CORS_ORIGINS`, `COOKIE_SECURE=true`
- `SMS_PROVIDER=africastalking`, `EMAIL_PROVIDER=smtp`, `MPESA_DRIVER=daraja`
- `VPN_RELAY_URL` (+ token) for live router control
- `RUN_WORKERS_IN_WEB=false` on the web service
- **Recommended:** `MPESA_CALLBACK_IP_ALLOWLIST`, `ALERT_EMAIL_TO`, `CAPTCHA_PROVIDER=turnstile` (+ keys)

### Email (SMTP) vs SMS (Africa’s Talking)

**Email and SMS are separate providers.** Africa’s Talking never sends product email; SMTP never sends SMS.

| Mode | When | Env |
| --- | --- | --- |
| Console | Local / CI only | `EMAIL_PROVIDER=console` — logs to stdout; **boot fails in production** |
| SMTP | Render / any prod | `EMAIL_PROVIDER=smtp` + `SMTP_HOST` / `SMTP_PORT` / `SMTP_USER` / `SMTP_PASS` / `EMAIL_FROM` |

**Recommend Resend or SES** (SMTP credentials from their dashboard; verify `EMAIL_FROM` domain):

```bash
EMAIL_PROVIDER=smtp
SMTP_HOST=smtp.resend.com
SMTP_PORT=587
SMTP_SECURE=false
SMTP_USER=resend
SMTP_PASS=re_xxxxxxxx   # Resend API key as SMTP password
EMAIL_FROM=NetPort <noreply@your-verified-domain.com>
```

Email is used for: staff invite / verify / password reset; subscriber password reset when email is on file; ops alerts (`ALERT_EMAIL_TO`); platform dunning / SaaS suspend / purge notices to ISP owners. Full channel notes: [COMMS.md](./COMMS.md). ISP→NetPort SaaS billing (Till/bank in DB): [SAAS_BILLING.md](./SAAS_BILLING.md). Optional STK for SaaS fees uses `MPESA_PLATFORM_CONSUMER_KEY` / `MPESA_PLATFORM_CONSUMER_SECRET` when receiving credential mode is `platform_app`; passkey lives encrypted in `platform_receiving_settings`.

### Support assistant, WhatsApp and Android app (optional)

| What | Where | Notes |
| --- | --- | --- |
| `ANTHROPIC_API_KEY` | API **and** worker | For NetPort-paid tiers. ISPs with their own key don't need it. Set `ASSISTANT_KES_PER_USD` and `ASSISTANT_MARKUP` to your rates. |
| `META_APP_ID`, `META_APP_SECRET`, `META_ES_CONFIG_ID`, `META_WEBHOOK_VERIFY_TOKEN` | API **and** worker | All four or none. Needs a Meta app approved as a Tech Provider with Embedded Signup. |
| Meta webhook | Meta app dashboard | URL `{API_PUBLIC_URL}/webhooks/whatsapp`, the same verify token, field `messages`. |
| Paystack (NetPort's own invoices) | Paystack dashboard → Settings → API Keys & Webhooks | Live webhook URL `{API_PUBLIC_URL}/webhooks/paystack-platform`; the secret key goes in *Platform → Receiving*, not in env. |
| Map tiles (optional) | MapTiler or another tile provider | Vercel `VITE_MAP_TILE_URL`, `VITE_MAP_ATTRIBUTION`. Without them the map uses OpenStreetMap's public tiles, which are not meant for heavy use. |
| `NETPORT_API_URL` | GitHub repository variable | Used by the *Android app (TWA)* action. |
| `TWA_KEYSTORE_<KEY>`, `TWA_KEYSTORE_PASS_<KEY>` | GitHub secrets (environment `android-release`) | One signing key per ISP. **Back it up**: a lost key means the app can't be updated. |

`vercel.json` sends `/.well-known/assetlinks.json` to the API; change the host there if yours is not `api.netport.co.ke`.

### Hubs and plan limits

| Variable | What it does |
| --- | --- |
| `ROUTER_HUBS` | JSON list of hubs. Give each one its `controlUrl` once there are two, so the API can switch over ([hub/README.md](../hub/README.md#second-hub)). |
| `VPN_RELAY_URL` / `VPN_RELAY_TOKEN` | Control service of the first hub, and the token shared by all hubs. |
| `HUB_API_TOKEN` | Token the hubs use to call `/radius/*`. |
| `TRIAL_SUBSCRIBER_CAP` | Active subscribers on a free trial (50). |

After updating a hub's files, run `docker compose up -d --build` on it. FreeRADIUS now talks to the control service, so update both together.

### Custom domain TLS (optional automation)

After an ISP verifies their CNAME in **Admin → Settings → Custom domain**, the API can attach the hostname to the Vercel SPA project so TLS is issued automatically.

| Variable | Where | Notes |
| --- | --- | --- |
| `VERCEL_TOKEN` | Render env group (API + worker) | Account/token with permission to manage Domains on the SPA project. [Create token](https://vercel.com/account/tokens). |
| `VERCEL_PROJECT_ID` | same | Vercel → Project → Settings → General → Project ID |
| `VERCEL_TEAM_ID` | same, optional | `team_…` when the project belongs to a team (required for team-scoped projects) |
| `CUSTOM_DOMAIN_CNAME_TARGET` | same | Default `cname.vercel-dns.com` — what ISPs CNAME to |

If these are unset, verify still marks the domain `active` for NetPort CORS/branding, and the admin UI shows **TLS automation not configured** with manual “add hostname in Vercel → Domains” steps.

Setup checklist:

1. Create a Vercel API token (scope: the team/project that hosts the SPA).
2. Copy the SPA **Project ID** (and **Team ID** if applicable).
3. Set `VERCEL_TOKEN`, `VERCEL_PROJECT_ID`, and optionally `VERCEL_TEAM_ID` on Render (`netport-shared` or the API service). Redeploy/restart the API.
4. Confirm Admin → Settings → Custom domain no longer shows the “TLS automation not configured” banner.
5. Add a test hostname, create the CNAME **and the TXT record shown beside it** (`_netport.<host>`, proof that the ISP owns the domain), click **Verify** — toast should mention Vercel attach / certificate.

## First boot

```bash
# Local infra
docker compose up -d postgres redis

cd backend
npm ci
npm run db:migrate
NETPORT_OWNER_PASSWORD='…' npm run bootstrap:owner -- --email you@company.com --name "You"
npm run start:dev          # API :3000 (+ workers if RUN_WORKERS_IN_WEB=true)
```

Frontend: `npm run dev` (Vite, typically :8080).

Local URLs after bring-up: app `http://localhost:8080`, API health `http://localhost:3000/health`. Smoke logins (platform / staff slug `smoke-isp-1123` / subscriber OTP via DevSMS): see [`RUNBOOK.md`](RUNBOOK.md).

## Health

- `GET /health` — process + DB (Render health check)
- Ready/deep checks must not depend on Daraja or routers (avoids restart loops)

## CI

On pull requests, `scripts/docs-freshness.mjs` fails when product code changes but its doc (listed in `docs/freshness.json`) doesn't. If no doc needs a change, add `Docs-not-needed: <reason>` to a commit message.

GitHub Actions (`.github/workflows/ci.yml`) on push/PR: frontend lint + `tsc` + build; backend lint + `tsc` + Jest (unit + e2e) against a Postgres 16 service with `netport_app` role.
