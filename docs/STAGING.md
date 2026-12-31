# Staging: a test copy that cannot touch real customers

Staging is a second, small NetPort with invented data. A change is tried there before it goes live. **[Owner]** marks what only the owner can do.

It is **not** the place for a restored backup: real data goes only into a closed recovery room ([BACKUP_AND_RESTORE.md](./BACKUP_AND_RESTORE.md)).

## What it refuses

With `APP_ENV=staging` the server:

| Danger | What happens |
| --- | --- |
| A live key, address, hub or database in its settings | It does not start, and names the setting |
| `MPESA_ENV=production`, or a live payment key in any setting | It does not start |
| A database that is not marked as staging, or holds a copy of the live data | It does not start |
| SMS, WhatsApp or email to a person who is not on the list | Refused. An empty list means nobody |
| Saving a production M-Pesa account or a live gateway key | Refused with a message |
| Using such a key that was saved earlier | Refused before it is sent |
| A connection to any server that is not on the list | Refused |

The website shows an orange STAGING bar, stays out of search engines, and does not start when it points at the live server.

The live service has none of these settings, so none of these checks runs there. One thing works the other way round: a database marked as staging refuses a server without `APP_ENV=staging`. The live database can never be marked, because only an empty one can.

## Setting it up

**[Owner]** Steps 1, 2, 3 and 8 need the owner.

1. **A separate Render workspace** for staging, with its own bill. Not the live one: no shared network, no shared settings.
2. **Fingerprints of the live settings.** In the live workspace open `netport-api` → *Shell* and run:

   ```
   node dist/cli/staging.js fingerprint
   ```

   It reads only and prints one long line of one-way codes; no key can be made from it. Keep the line for step 5. Make a new one whenever a live key, address or hub changes.
3. **New test accounts**: M-Pesa sandbox, Paystack test keys, a test mailbox, and an SMS sandbox. Never copy a live key.
4. **In the staging workspace create** a Postgres 16 database, a Key Value service (`noeviction`) and a web service from this repository, folder `backend`. Turn automatic deploys on for the staging branch only.

   | Field | Value |
   | --- | --- |
   | Build | `npm ci --include=dev && npm run build` |
   | Pre-deploy | `node dist/cli/staging.js prepare && node scripts/app-db-role.js ensure && npm run db:migrate:prod && node scripts/app-db-role.js ensure` |
   | Start | `node scripts/app-db-role.js run dist/main.js` |
   | Health check | `/health` |

   `prepare` must stay first. It checks the settings and marks the empty database before anything is written to it.
5. **Settings.** Type them by hand; do not copy the live list. All secrets are new.

   | Setting | Value |
   | --- | --- |
   | `APP_ENV` | `staging` |
   | `STAGING_LIVE_FINGERPRINTS` | The line from step 2 |
   | `STAGING_ALLOWED_RECIPIENTS` | Your own test phones and emails, separated by commas |
   | `STAGING_ALLOWED_HOSTS` | Only if a test needs another server, for example a test SMS company or the storage for logos |
   | `NODE_ENV` | `production` |
   | `PUBLIC_APP_URL`, `API_PUBLIC_URL`, `TENANT_BASE_DOMAIN`, `CORS_ORIGINS` | A different domain from the live one |
   | `MPESA_ENV` | `sandbox` |
   | `SMS_PROVIDER`, `EMAIL_PROVIDER` | `console` writes messages to the log only. Or the test accounts |
   | `RUN_WORKERS_IN_WEB` | `true`, as on the live pilot |
   | `ROUTER_HUBS` | Empty, or the test hub |
   | The rest | As in [DEPLOYMENT.md](./DEPLOYMENT.md), with staging values |

6. **The website**: a static site in the same workspace, from the main folder. Not a copy of the Vercel project: `vercel.json` allows and forwards to the live server only.

   | Field | Value |
   | --- | --- |
   | Build | `npm ci && npm run build` |
   | Folder | `dist` |
   | Settings | `VITE_APP_ENV=staging`, `VITE_API_URL=<staging API>`, `VITE_TENANT_BASE_DOMAIN=<staging domain>` |
   | Rewrites, in this order | `/hotspot/*` → `/portal.html`, then `/*` → `/index.html` |

7. **Invented data only.** Create the owner with `npm run bootstrap:owner:prod`, then an ISP by signing up. Never import a real customer list.
8. **A test hub and router**, if routers are tested: own server, own keys, other tunnel addresses. The laboratory router is never connected to both hubs at the same time.

## Proving the blocks

Do this once after the setup, and again after changes to `backend/src/config/staging*`. Every line must be refused.

| Try on staging | Expected |
| --- | --- |
| Send a password reset to an email that is not on the list | "Staging refused a message" in the log; nothing arrives |
| Save an M-Pesa account as *production* | "This is a test copy" |
| Set `MPESA_ENV=production` | The release fails and names `MPESA_ENV`; put it back |
| Put a live hub's public address in `ROUTER_HUBS` | The release fails and names `ROUTER_HUBS`; put it back |
| Look at the website | Orange STAGING bar on the app and on the Wi-Fi portal |

A refused start does not stop staging: Render keeps the version before.

## If it does not start

| Message | Do this |
| --- | --- |
| "is the live one; staging needs its own" | Make a new value. Do not remove the fingerprint |
| "has no DATABASE, …" | The line from step 2 is missing or cut off |
| "is not marked as a staging database" | Run `prepare` on an **empty** database. If it is not empty, make a new one |
| "already holds accounts" | Wrong database, or migrations ran before `prepare`. Make a new empty one |
| "This is a staging database, but APP_ENV is not staging" | Set `APP_ENV=staging` again |
| "Staging refused a connection to …" | Add the server to `STAGING_ALLOWED_HOSTS` only if it is a test server |
