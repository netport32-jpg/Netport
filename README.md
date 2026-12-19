# NetPort — ISP customer care platform

Multi-tenant SaaS for Kenyan ISPs: subscriber portal, staff console, platform ops. Collections settle to each ISP's M-Pesa Paybill/Till; NetPort never pools subscriber funds.

## Stack

- **Frontend**: Vite + React (Vercel)
- **API + workers**: NestJS on Render (`dist/main`, `dist/worker`)
- **Postgres** + **Redis** (BullMQ, RLS tenancy)
- **VPN relay** for router control (separate VPS)

## Quick start

```powershell
docker compose up -d postgres redis
cd backend
cp .env.example .env   # already present for local; adjust secrets if needed
npm ci
npm run db:migrate
$env:NETPORT_OWNER_PASSWORD='ChangeMe123!'
npm run bootstrap:owner -- --email owner@netport.local --name "You"
npm run start:dev
```

```powershell
# repo root
cp .env.example .env.local
npm ci
npm run dev
```

API: `http://localhost:3000` · App: Vite port (see terminal, usually `8080`).

## Docs

| Doc | Contents |
| --- | --- |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | Multi-tenant topology |
| [docs/API.md](docs/API.md) | Session + API contract for UI agents |
| [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) | Vercel + Render |
| [docs/SECURITY.md](docs/SECURITY.md) | Auth, RLS, hardening |
| [docs/MPESA.md](docs/MPESA.md) | Daraja modes, matching, webhooks |
| [docs/ROUTERS.md](docs/ROUTERS.md) | NAS/CPE + VPN relay |
| [docs/RUNBOOK.md](docs/RUNBOOK.md) | Operator steps |
| [docs/SCHEMA.md](docs/SCHEMA.md) | Data model overview |
| [docs/DESIGN_SYSTEM.md](docs/DESIGN_SYSTEM.md) | UI tokens |
| [docs/research/](docs/research/) | Locked research + DECISIONS |
| [docs/research/HOSTING_PILOT_KE.md](docs/research/HOSTING_PILOT_KE.md) | Kenya pilot hosting comparison |
| [docs/PRODUCT_ADVICE.md](docs/PRODUCT_ADVICE.md) | Plain-language product advisory |

## Scripts

| Where | Command | Purpose |
| --- | --- | --- |
| backend | `npm run db:migrate` | Apply Drizzle SQL migrations |
| backend | `npm run bootstrap:owner` | Create/reset platform owner (no seed.sql) |
| backend | `npm test` | Jest unit + e2e (Postgres required) |
| backend | `npm run start:worker` | Production worker entry |
| root | `npm run build` | Frontend production build |
