# Operator runbook

## Local bring-up

```powershell
docker compose up -d postgres redis
cd backend
npm ci
npm run db:migrate
$env:NETPORT_OWNER_PASSWORD='ChangeMe123!'
npm run bootstrap:owner -- --email owner@netport.local --name "Platform Owner"
npm run start:dev
```

In another terminal (repo root):

```powershell
npm run dev
```

## Logins (local smoke)

App: `http://localhost:8080` · API health: `http://localhost:3000/health`.

| Who | URL | Credentials |
| --- | --- | --- |
| Platform owner | `/auth/platform` | `owner@netport.local` / `ChangeMe123!` (from `NETPORT_OWNER_PASSWORD` + `bootstrap:owner`) |
| ISP staff | `/auth/staff` | Workspace slug `smoke-isp-1123` · `owner@smoke-isp-1123.local` / `ChangeMe123!` (after signup/invite for other tenants) |
| Subscriber | `/auth/login?tenant=smoke-isp-1123` | Phone `0711223344` / `ChangeMe123!` (local dev database only). A new subscriber chooses a password from the link staff send; code login is off unless the ISP turns it on, and with `SMS_PROVIDER=console` messages are printed in the API terminal as **DevSMS**. Real subscribers open their ISP's own address and never type a slug. |

**Staff in each department** (local only): `cd backend; npm run seed:test-staff -- --tenant smoke-isp-1123` creates or resets these, all with password `ChangeMe123!` (or `TEST_STAFF_PASSWORD`), workspace `smoke-isp-1123`, at `/auth/staff`. It refuses to run with `NODE_ENV=production`.

| Department | Email | Role |
| --- | --- | --- |
| Management | `manager@smoke-isp-1123.local` | Super Admin |
| Customer care | `support@smoke-isp-1123.local` | Customer Service |
| Finance | `accounts@smoke-isp-1123.local` | Accounting |
| Sales & marketing | `marketing@smoke-isp-1123.local` | Marketing |
| Network operations | `noc@smoke-isp-1123.local` | Technical Support |
| Field installations | `field@smoke-isp-1123.local` | Field Technician (custom role) |

## Fresh database

```powershell
# WARNING: destroys local data
docker compose down -v
docker compose up -d postgres redis
cd backend; npm run db:migrate
# then bootstrap:owner again — never seed.sql in boot path
```

## M-Pesa sandbox

`MPESA_DRIVER=mock` locally. Initiate STK, then `POST /payments/:id/dev-simulate` `{ "outcome": "success" }` (staff/subscriber as allowed). Production forbids mock.

## Stuck STK

Lost and failed callbacks recover by themselves (see [MPESA.md](./MPESA.md#when-a-callback-is-lost)). For Paybill payments made while the API was down, import the Org statement CSV under admin payments. Till suspense: staff approve from payments queue.

## Deploy

Full steps, who approves, and how to undo it: [RELEASE_AND_ROLLBACK.md](./RELEASE_AND_ROLLBACK.md).

1. Merge → Render builds web + worker; web runs `db:migrate:prod` preDeploy
2. Vercel builds frontend
3. Smoke: `/health`, platform login, one STK sandbox on a trial tenant

## Incidents

Alerts and first steps: [ALERTS.md](./ALERTS.md). Somebody got in, or data left: [SECURITY_INCIDENT.md](./SECURITY_INCIDENT.md).

| Symptom | Check |
| --- | --- |
| Staff land on subscriber portal | Session `role` must be `staff`; guards use `homePathFor` |
| RLS leaks | Confirm `DATABASE_URL` role has `rolbypassrls = false` |
| Callbacks 503 | Web service not Free / sleeping; path must stay `/webhooks/lnm/...` |
| `503 TEMPORARILY_UNAVAILABLE` | Database down, full or too slow: check Render Postgres CPU, connections and slow queries. The API reconnects by itself. |
| "Counting rate limits in memory" in logs | Redis unreachable. Payments and logins work; messages and router commands wait until it is back. |
| ISP got "disconnections are on hold" | Check that ISP's M-Pesa callbacks before anyone suspends customers by hand. |
| Backup cron red | Read its log: no S3 settings, or the dump was empty. |
| Router commands fail | `VPN_RELAY_URL` reachable; hub tunnel up |
