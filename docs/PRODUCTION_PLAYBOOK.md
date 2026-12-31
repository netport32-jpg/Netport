# Production playbook

How NetPort behaves when things break, what to run it on, and how to move later. Failures were tested in December 2026 on one Windows PC with 20,500 customers; size was tested with 838,000 (below). The numbers show direction, not what Render will do. No real ISP, real M-Pesa traffic or fleet of real MikroTiks has been tested yet.

## What happens when something fails

| Fails | Customers online | New PPPoE logins | Payments | Comes back by itself |
| --- | --- | --- | --- | --- |
| NetPort API | Stay online | Known customers: hub cache. New customers: no | STK recovered later. Direct Paybill: statement import | Yes |
| Postgres | Stay online | Hub cache | Same as above | Yes, API reconnects |
| Redis | Stay online | Work | Credited. SMS and router commands wait | Yes |
| One hub | Stay online unless traffic runs through it | Second hub | Work | Yes, if two hubs run |
| M-Pesa | Stay online. Mass cut-off pauses and the owner is emailed | Work | Expired prompts re-checked for 24 hours | Yes |
| SMS provider | Work | Work | Work. Code sign-in fails, password works | Yes |
| Vercel | Stay online | Work | App unreachable. Paybill works | Yes |
| The ISP's own uplink | Offline | Offline | M-Pesa on mobile data works | Not ours: incident page shows it |

## Services

| Stage | Run | Why |
| --- | --- | --- |
| **Pilot** (1 to 3 ISPs) | Vercel; Render API with workers inside; Postgres Basic with PITR; paid Key Value; 1 hub VPS; S3-type storage for backups; uptime monitor; error tracking | Small, but nothing on a free plan: free services sleep and lose callbacks |
| **Paying customers** | Separate worker; second hub in another data centre; larger Postgres; staging copy | One restart no longer stops everything |
| **About 10,000 customers and up** | 2 API instances; Postgres Pro with high availability; connection pooling | The database is then the only single point |

- **Containers:** yes for the hub (Docker Compose, already there). The API can stay on Render's Node runtime.
- **Kubernetes:** no. One API, one worker and one database don't need it, and it adds ways to fail. Look again with a full-time operations person and several services that scale separately.
- **Microservices:** no. The API is one program split into modules; the hub is separate because it must survive the API.
- **Error tracking and an outside uptime monitor are not wired in yet.** Built-in alerts can't report that NetPort itself is down.

## Moving from pilot to bigger resources

Safe if these are true from day one:

1. **Own domain.** Routers, hubs, M-Pesa and phones store addresses. Use `api.<domain>` and `hub1.<domain>`, never `onrender.com` or an IP. Registered M-Pesa URLs are the slowest to change.
2. **Keep `DATA_ENCRYPTION_KEY`, `TOKEN_HASH_SECRET` and the hub keys** in a password manager. Without the first, stored M-Pesa and router secrets cannot be read.
3. **One region** for API, Postgres and Redis.

Larger plan on the same provider: a short restart. To another provider: rehearse with a restore, lower DNS time-to-live the day before, stop workers, final dump and restore, compare counts of customers, payments and credits, switch DNS, keep the old API read-only for a day, then import the M-Pesa statement for the gap. Do it between 01:00 and 04:00.

## Tested with 838,000 customers

One large ISP of 50,000 customers and 394 ISPs of 2,000, all online, 1,676 routers, on the same PC as the database (December 2026). The plan was a million; the PC's disk was full at 838,000.

| What | Result |
| --- | --- |
| Customer opens the app | About 30 ms a page; 79 requests a second on one API process |
| Staff of the 50,000-customer ISP | Customer list 0.15 s, payments 0.19 s, search 0.5 s, Today 0.7 s (1.2 s at worst) |
| PPPoE and hotspot logins | About 100 a second for each API processor core. More cores: more logins. The PC was too small to prove how far that goes |
| Session updates from routers, in batches | About 6,000 a second. A million customers online send about 3,300 |
| Daily billing run | 2,000-customer ISP: 7 s. 50,000-customer ISP: 2,000 invoices and reminders in 77 to 98 s, the rest in the next runs |
| Outage check, all routers | 4 s; 19 s when 60 incidents start at once |
| NetPort's own hourly work, 395 ISPs | 14 s |

What this means for servers. These are estimates to check again with real traffic:

| Customers | API | Worker | Database | Hubs |
| --- | --- | --- | --- | --- |
| Up to 10,000 | 1 small | Inside the API | 1 processor, 2–4 GB | 2 |
| 100,000 | 2–3 | 1 | 2–4 processors, 8–16 GB, with a standby copy | 2–4 |
| 1,000,000 | 8–12 | 3–4 | 8–16 processors, 64 GB, with a standby copy and connection pooling | 1 pair for every few hundred routers |

After a region loses power, everyone logs in again at once: 50,000 customers need about 2 minutes on 4 API cores. Routers keep retrying, so it is slow, not broken.

**A million is not a setting you turn on.** Before 100,000 customers, repeat this test on the real servers, split old session rows by month, and have someone on call.

## Watch these

| Signal | Act when |
| --- | --- |
| `/ready` from outside ([ALERTS.md](./ALERTS.md)) | 2 failures in a row |
| `mpesa_callbacks` still `received` or `error` after 10 minutes | Any |
| No successful payment for an ISP in its busy hours | 60 minutes |
| Database connections, CPU, storage | 70% |
| Last good backup | Older than 26 hours |

## Order of work when updating

1. API first, then the hubs (a new hub sends session updates in batches, which an older API refuses; it keeps them meanwhile).
2. Each ISP's routers: run the setup line again for script version 4.
3. The API must answer on its own domain (`api.netport.co.ke`). The website's security policy no longer allows `onrender.com` addresses.

## Known gaps, most important first

1. Pull Transactions API, for direct Paybill payments made while the API is down.
2. The accounts for outside monitoring and error tracking ([ALERTS.md](./ALERTS.md)). The app is ready for both.
3. A pilot on real routers with real M-Pesa, including unplugging the hub and stopping the API on purpose.
4. Independent penetration test; data protection registration.
5. Staff lists count all matching rows on each page (about 0.2 s for the 50,000-customer ISP). Change to "next page" loading before ISPs reach several hundred thousand.
