# Deployment: Vercel (SPA) + Render (API/worker/DB/KV) — Research for NetPort

_Last researched: 23 Nov 2026. Frontend: Vite + React SPA at the repo root. Backend: NestJS 11 in `backend/` (`build: nest build`, `start:prod: node dist/main`), BullMQ, Drizzle, Postgres._

## 0. TL;DR

1. **Never run the API on a Render Free instance.** Free web services **spin down after 15 min idle** and take about 1 min to wake. Daraja **does not retry** callbacks, so payments would be silently lost. Free Postgres **expires after 30 days**; free Key Value has **no persistence**.
2. **Key Value for BullMQ must be `maxmemoryPolicy: noeviction`.** The Render default is `allkeys-lru`, which silently drops jobs. Blueprints **require `ipAllowList`** on Key Value; use `[]` for private-network only.
3. **All Render resources go in `frankfurt`.** It is the closest Render region to Kenya, and the private network only connects services in the **same region**.
4. **`*.netport.co.ke` on Vercel needs a wildcard cert via DNS-01.** Either use Vercel nameservers, or delegate `_acme-challenge` with NS records to Vercel.
5. **Vercel Hobby is for non-commercial use only.** A paying SaaS must be on **Pro** (USD 20/seat/mo).
6. **Vite env vars are baked in at build time** (`VITE_*`). Changing them requires a redeploy, and they must never contain secrets.
7. **The router VPN hub cannot run on Render.** There is no inbound UDP or TUN (see ROUTER_CONTROL.md). Budget a USD 5–12/mo VPS.

## 1. Vercel — SPA configuration

### 1.1 `vercel.json` (repo root)

```json
{
  "$schema": "https://openapi.vercel.sh/vercel.json",
  "framework": "vite",
  "buildCommand": "npm run build",
  "outputDirectory": "dist",
  "rewrites": [
    { "source": "/(.*)", "destination": "/index.html" }
  ],
  "headers": [
    { "source": "/assets/(.*)",
      "headers": [{ "key": "Cache-Control", "value": "public, max-age=31536000, immutable" }] },
    { "source": "/index.html",
      "headers": [{ "key": "Cache-Control", "value": "no-cache" }] },
    { "source": "/(.*)",
      "headers": [
        { "key": "Strict-Transport-Security", "value": "max-age=63072000; includeSubDomains; preload" },
        { "key": "X-Content-Type-Options", "value": "nosniff" },
        { "key": "X-Frame-Options", "value": "DENY" },
        { "key": "Referrer-Policy", "value": "strict-origin-when-cross-origin" },
        { "key": "Permissions-Policy", "value": "camera=(), microphone=(), geolocation=()" },
        { "key": "Content-Security-Policy", "value": "default-src 'self'; connect-src 'self' https://api.netport.co.ke; img-src 'self' data: https:; style-src 'self' 'unsafe-inline'; script-src 'self'; frame-ancestors 'none'" }
      ] }
  ]
}
```

- Vercel serves real files first (filesystem precedence), so the catch-all rewrite only hits client-side routes. `/.well-known/acme-challenge` is reserved and cannot be rewritten.
- Tune the CSP once analytics/error tracking is added (e.g. Sentry's `connect-src`).
- **Optional same-origin API proxy:** `{ "source": "/api/(.*)", "destination": "https://api.netport.co.ke/$1" }`. This removes CORS and third-party-cookie problems on **ISP custom domains** (e.g. `portal.myisp.co.ke`, which is cross-site to `netport.co.ke`). The trade-offs are an extra hop, and the API sees Vercel's IP in `X-Forwarded-For`, so rate limiting must read the forwarded client IP. **M-Pesa callbacks must hit Render directly, never through Vercel.**

### 1.2 Environment variables

- Only `VITE_`-prefixed vars reach the bundle, and they are **inlined at build**. Set them per environment (Production / Preview / Development) in Vercel project settings, and **redeploy after changes**.
- Expected vars: `VITE_API_BASE_URL` (`https://api.netport.co.ke` or `/api` if proxied), `VITE_ROOT_DOMAIN` (`netport.co.ke`), `VITE_SENTRY_DSN` (public DSN is OK).
- **No secrets** (Daraja keys, AT keys) in the frontend, ever.
- Preview deployments: either protect them (Vercel Deployment Protection) or point them at a staging API. Never point previews at production data.

### 1.3 Tenant portals on wildcard subdomains

1. Buy `netport.co.ke` from a KENIC-accredited registrar. Either **(a)** set nameservers to `ns1.vercel-dns.com` / `ns2.vercel-dns.com` (simplest; wildcard works with no further setup), or **(b)** keep your DNS host and add:

   | Type | Name | Value |
   | --- | --- | --- |
   | NS | `_acme-challenge` | `ns1.vercel-dns.com.` |
   | NS | `_acme-challenge` | `ns2.vercel-dns.com.` |
   | CNAME | `*` | `cname.vercel-dns-0.com.` (or the project-specific target shown in Settings → Domains) |

   Then use "Enable Vercel DNS" on the domain without changing the registrar. **Keep those NS records forever**, or certificate renewal fails months later.
2. Add `netport.co.ke`, `app.netport.co.ke` (staff console), and `*.netport.co.ke` to the Vercel project. Vercel issues **one wildcard cert** covering one label level (`acme.netport.co.ke`, but not `x.acme.netport.co.ke`).
3. **API on Render**: add `api.netport.co.ke` as a Render custom domain (HTTP-01 cert), with a `CNAME api → <service>.onrender.com` record in whichever DNS is authoritative. If DNS is on Vercel, add it in Vercel DNS.
4. **CAA**: if you publish CAA, allow `letsencrypt.org` (and `issuewild`).
5. **Tenant resolution in the SPA**: read `location.hostname`, strip `VITE_ROOT_DOMAIN`, and call `GET /public/tenants/resolve?host=…`. Reserve slugs (`app`, `api`, `www`, `admin`, `status`, `mail`).
6. **ISP custom domains** (`portal.myisp.co.ke`): add them via the Vercel Domains API per tenant, and show the ISP the CNAME record to create. Store them in `tenant_domains`.
7. **Security**: `co.ke` is already on the Public Suffix List, so `*.netport.co.ke` subdomains are same-site to each other. Do **not** set cookies with `Domain=.netport.co.ke`; use host-only cookies to keep tenants isolated. Since tenants cannot publish code, PSL submission for `netport.co.ke` is not required.
8. CORS on the API: allow `https://*.netport.co.ke` plus the verified custom domains, read dynamically from the DB, with `credentials: true` only for exact origin matches.

## 2. Render — Blueprint (`render.yaml` at repo root)

```yaml
envVarGroups:
  - name: netport-shared
    envVars:
      - key: NODE_ENV
        value: production
      - key: TZ
        value: UTC                  # store UTC; compute Daraja timestamps explicitly in EAT
      - key: APP_PUBLIC_URL
        value: https://api.netport.co.ke
      - key: ENCRYPTION_KEY        # tenant secret encryption (Daraja keys, router creds)
        sync: false
      - key: JWT_SECRET
        sync: false
      - key: AT_API_KEY
        sync: false

services:
  - type: web
    name: netport-api
    runtime: node
    region: frankfurt
    plan: 0.5c-512mb             # USD 7; move to 1c-2g (USD 25) when CPU/RAM > 70%
    rootDir: backend
    buildCommand: npm ci && npm run build
    preDeployCommand: npm run db:migrate   # paid plans only; migrations must be backward compatible
    startCommand: node dist/main
    healthCheckPath: /health
    maxShutdownDelaySeconds: 60
    autoDeploy: true
    envVars:
      - fromGroup: netport-shared
      - key: DATABASE_URL
        fromDatabase: { name: netport-db, property: connectionString }
      - key: REDIS_URL
        fromService: { type: keyvalue, name: netport-kv, property: connectionString }

  - type: worker
    name: netport-worker
    runtime: node
    region: frankfurt
    plan: 0.5c-512mb
    rootDir: backend
    buildCommand: npm ci && npm run build
    startCommand: node dist/worker      # separate Nest bootstrap that only registers BullMQ processors
    maxShutdownDelaySeconds: 120        # let in-flight router/payment jobs finish
    envVars:
      - fromGroup: netport-shared
      - key: DATABASE_URL
        fromDatabase: { name: netport-db, property: connectionString }
      - key: REDIS_URL
        fromService: { type: keyvalue, name: netport-kv, property: connectionString }

  - type: cron
    name: netport-nightly-backup
    runtime: node
    region: frankfurt
    plan: 0.5c-512mb
    rootDir: backend
    schedule: "0 0 * * *"               # cron schedules are UTC → 03:00 EAT
    buildCommand: npm ci && npm run build
    startCommand: node dist/scripts/backup-to-object-storage   # pg_dump → R2/S3, 35-day retention
    envVars:
      - fromGroup: netport-shared
      - key: DATABASE_URL
        fromDatabase: { name: netport-db, property: connectionString }

  - type: keyvalue
    name: netport-kv
    region: frankfurt
    plan: 256mb                  # USD 10, disk-backed persistence
    maxmemoryPolicy: noeviction  # REQUIRED for BullMQ
    persistenceMode: journal-snapshot
    ipAllowList: []              # private network only

databases:
  - name: netport-db
    region: frankfurt
    plan: 0.5c-1g                # USD 19; 0.1c-256mb (USD 6) is too small for Nest + Drizzle + BullMQ bookkeeping
    postgresMajorVersion: "17"   # pin; cannot change after creation
    databaseName: netport
    user: netport
    ipAllowList: []              # private only; open temporarily for admin access
```

Notes and gotchas:
- **`preDeployCommand`** runs after build and before start, on **paid** web/private/worker services only. It runs on the API only, so the worker must tolerate the brief window where the new schema is live and the old worker code is still running. Use expand→migrate→contract migrations.
- **Zero-downtime deploys**: Render starts the new instance, waits for a healthy `healthCheckPath`, then sends SIGTERM to the old one. Implement Nest `enableShutdownHooks()`, and have the worker call `worker.close()` on SIGTERM.
- **Health check**: `/health` should return 200 when the process is up and the DB ping is under 1 s. **Do not** include Daraja/AT/router checks (they cause flapping restarts). Expose `/health/deep` separately for monitoring.
- **Workers and cron jobs cannot receive inbound traffic.** All callbacks (Daraja, AT delivery reports, WhatsApp webhooks) go to `netport-api`.
- **Frequent schedules** (STK sweeper every minute, expiry/suspension runs, reconciler) belong in **BullMQ job schedulers** inside the worker, not in Render cron. Render cron is billed per minute and cold-builds. Use Render cron for nightly backups/reports only (max run 12 h).
- **BullMQ on Render KV**: ioredis needs `maxRetriesPerRequest: null` for workers; the internal URL is `redis://` on the private network. Alert when KV memory exceeds 70%, because `noeviction` causes **write errors when full**. Set `removeOnComplete`/`removeOnFail` with age/count limits.
- **Connection limits**: Postgres plans allow 100 connections. Keep the pool around 10 per process, or enable `connectionPool: pgbouncer` later.
- **Outbound IPs**: Render egress IPs are shared per region. Safaricom does **not** require allowlisting NetPort's outbound IP for Daraja, but some bank APIs do. A dedicated IP set costs USD 100/mo on Pro.
- **Inbound IP rules for web services** exist only on the Scale plan (USD 499). Enforce the Safaricom IP allowlist **in app code**.
- Bandwidth: Hobby includes 5 GB/mo, Pro 25 GB; then USD 0.15/GB. The API is JSON-only, so this is fine.

## 3. Plan limits that matter

| Item | Free | Paid |
| --- | --- | --- |
| Web service | Spins down after 15 min idle; about 1 min cold start; 750 instance-hours/workspace/mo | Always on; `0.5c-512mb` USD 7, `1c-2g` USD 25 |
| Background worker | **No free tier** | From USD 7 |
| Postgres | 1 GB, **expires after 30 days** (+14-day grace), **no PITR/backups**, one per workspace | `0.1c-256mb` USD 6, `0.5c-1g` USD 19, `1c-2g` USD 40; storage USD 0.30/GB |
| Key Value | 25 MB, **no persistence** | `256mb` USD 10, `1g` USD 20 (disk-backed) |
| PITR window | — | **3 days (Hobby workspace) / 7 days (Pro+)**; upgrading does not backfill |
| Logical exports | — | On demand, retained 7 days |
| Workspace | Hobby USD 0 (1 seat, 25 services, 7-day logs) | Pro USD 25/mo (unlimited seats, 14-day logs, autoscaling, audit logs) |

## 4. Monthly cost estimate (pilot: 3–10 ISPs, ≤5,000 subscribers)

| Item | USD/mo |
| --- | --- |
| Render Pro workspace (needed once there are 2+ engineers, for 7-day PITR) | 25 |
| `netport-api` 0.5c-512mb | 7 |
| `netport-worker` 0.5c-512mb | 7 |
| Postgres 0.5c-1g + ~10 GB storage | 19 + ~3 |
| Key Value 256mb | 10 |
| Nightly backup cron (~2 min/day) | <1 |
| Vercel Pro (1–2 seats) | 20–40 |
| VPN-hub VPS (WireGuard + router-gateway, optionally GenieACS) | 5–12 |
| Object storage for backups/exports (Cloudflare R2 / S3) | 1–3 |
| Error tracking / uptime monitor (free tiers) | 0 |
| **Platform subtotal** | **≈ USD 98–127 (≈ KES 12.7k–16.5k)** |
| SMS (pass-through to ISPs): e.g. 5,000 subs × 4 SMS × KES 0.80 | ≈ KES 16k (recovered via add-on pricing) |
| One-off: Safaricom + Airtel sender ID (AT) | KES 14,100 |

At about 2,000 billable subscribers × KES 25 = KES 50k/mo, the platform runs at roughly 30% of revenue during the pilot. Upgrade the API to `1c-2g` and add a second instance (Pro autoscaling) **before** declaring GA, so a single instance restart cannot drop callbacks.

## 5. Backups & DR

1. **Render PITR** (7 days on Pro) is the first line of defence for bad migrations and accidental deletes. Restoring creates a **new** instance; repoint `DATABASE_URL` afterwards.
2. **Nightly `pg_dump` → object storage** (R2/S3, different provider), encrypted, with 35-day retention plus a monthly copy kept 12 months. Payment records have tax retention needs (5+ years), so archive yearly snapshots.
3. **Deleting a Render Postgres instance deletes its backups.** Protect production with access control, and take a `pg_dump` before any deletion.
4. **Restore drill** monthly: restore the latest dump into a scratch DB and run row-count/checksum checks on `payments`.
5. Key Value is **not** a system of record. Every BullMQ job must be reconstructible from Postgres (desired-state + payment intents), so losing Redis means replaying from Postgres, not losing money.
6. Secrets: `ENCRYPTION_KEY` is stored outside Render too (password manager). Losing it makes all tenant Daraja and router credentials unrecoverable.

## Sources

- Render Blueprint spec (fields, plans, regions, preDeployCommand, keyvalue `ipAllowList`/`maxmemoryPolicy`): https://render.com/docs/blueprint-spec
- Render Key Value (eviction policies, persistence): https://render.com/docs/key-value
- Render Free tier limits: https://render.com/docs/free ; FAQ: https://render.com/docs/faq
- Render pricing (compute, Postgres, KV, workspace tiers, PITR windows): https://render.com/pricing
- Render Postgres backups/PITR: https://render.com/docs/postgresql-backups ; https://render.com/tutorials/postgres-on-render/backups-and-pitr
- Render private network / workers: https://render.com/docs/private-network ; https://github.com/render-oss/skills/blob/main/skills/render-background-workers/SKILL.md
- Render web services (port binding, TLS termination): https://render.com/docs/web-services.md
- Vercel wildcard domains & SSL (DNS-01): https://vercel.com/docs/domains/working-with-ssl ; nameservers: https://vercel.com/docs/domains/working-with-nameservers ; multi-tenant quickstart: https://vercel.com/docs/platforms/multi-tenant-platforms/quickstart ; external-DNS delegation example: https://vercel.com/docs/deployments/preview-deployment-suffix
- Vercel Hobby fair-use (non-commercial): https://vercel.com/docs/limits/fair-use-guidelines
- Vite env variables (build-time `VITE_` prefix): https://vite.dev/guide/env-and-mode
- Daraja no-retry behaviour (why free tier breaks payments): https://tech-stack.codeamanilabs.org/guide/daraja-api
