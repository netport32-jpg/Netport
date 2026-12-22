# Changing NetPort without breaking it

ISPs earn through this system. A bad change stops payments or takes customers offline.

## Every change

1. Branch from `main`. One purpose per pull request, small enough to read in 15 minutes.
2. Add a test that fails without the change. For payments, access and sign-in, also test it happening twice and at the same moment.
3. CI must be green: lint, types, tests, build, docs. Nobody pushes to `main` directly; turn on branch protection in GitHub.
4. A second person reads anything touching payments, sign-in, row security, router commands or migrations.
5. Try it on staging. Deploy Monday to Thursday, 09:00 to 15:00, never near month end. Watch errors and payments for 30 minutes.

## Database changes

The old and new versions run at the same time during a deploy, so each must work with the other's tables.

- **Expand, then contract.** Add the new column; deploy code that uses it; remove the old one in a later release. Never rename or drop in one step.
- Never edit a migration that has run in production. Write a new one.
- Start with `SET lock_timeout = '5s'`, so a blocked migration fails instead of stopping all traffic.
- On large live tables build indexes with `CREATE INDEX CONCURRENTLY`, by hand outside the migration (it can't run in a transaction). Migration 0031 is the exception: it must run before the first real ISP, or at night.
- Back up first, and try the migration on a restored copy.
- New table with `tenant_id`: row security enabled and forced, policy `tenant_id >= app_rls_lo() AND tenant_id <= app_rls_hi()`, and an index for each foreign key.

## Code rules

- No SMS, M-Pesa, router or AI call inside a database transaction.
- Every outside call has a time limit and a plan for "no answer".
- Anything that moves money or sends a message must be safe to run twice.
- Counters and balances change in SQL (`set n = n + 1`) or behind `for update`, never read-then-write.
- Web requests use `db.tx`; scheduled heavy work uses `db.asMaintenance`.
- Load pages with `lazy()`, and import icons by name.
- Risky features start switched off, on for one ISP, then for all.
- Never commit `.env`, keys or customer data. This repository is public.

## If a release goes wrong

Roll back first, look for the cause second: redeploy the previous version on Render and Vercel (this works because migrations only expand). Do not roll back the database. Post on the status page, check `mpesa_callbacks` for unfinished rows, then write down what happened and add the missing test.
