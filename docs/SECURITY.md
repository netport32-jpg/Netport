# Security model

## Tenancy

- Shared Postgres; every tenant row carries `tenant_id`.
- Runtime DB role is **NOSUPERUSER NOBYPASSRLS**; RLS policies enforce isolation.
- Request path sets `app.tenant_id` (and optional bypass only for system jobs / migrate).
- **JWT `tid` is the tenant** for authenticated calls. `X-Tenant-Slug` / `X-Tenant-Host` are public branding / OTP only (custom domain → active `custom_domains` row).

## Auth

| Principal | Method |
| --- | --- |
| Subscriber | SMS OTP (hashed, TTL, attempt + send limits). Console SMS adapter **dev only**. |
| Staff | Email + Argon2id, invites, password reset, email verify; see *Wrong passwords* below |
| Platform owner | Email + Argon2id; created only via `bootstrap:owner` CLI; same limits |

Access JWT short-lived; refresh httpOnly, rotated, reuse → family revoke.

**Wrong passwords** are counted per account name and per address, before the password is looked at (`sign_in_guesses`). Five in 15 minutes stop that address for that name; twenty from everywhere stop the name, except for an address that person signed in from in the last 30 days. So a stranger cannot lock the real person out. The answer is always the same, also for a name that does not exist. Staff and platform owners get an email. Setting a new password clears the count. Five wrong second-step codes lock the account for 15 minutes; only someone with the right password is told.

**New passwords**: 15 characters for staff, 12 with two-step sign-in, 10 for customers and resellers. Four plain words are fine. Each is checked against Have I Been Pwned with the first five characters of its hash only; if that service is away, a built-in list is used. Nobody is locked out for an older, shorter one.

**Robot check** (Cloudflare Turnstile, off until `CAPTCHA_PROVIDER=turnstile`): staff, platform and sign-up forms, sign-in codes, new-customer requests, and customer passwords after three wrong tries. The token must come from the page's own address and the right form. If Cloudflare is away, our key is wrong, or an ISP's own address is not in `CAPTCHA_HOSTS`, ten tries per address in 15 minutes go through without it.

**An email follows every change** of password, two-step method, recovery codes or a customer's sign-in details (to the old address). A password change asks for the second step again. `/auth/refresh` and `/auth/logout` refuse pages that are not ours or an ISP's.

Security events (`security.*`) are listed at `/platform/security` — see [SECURITY_OPS.md](./SECURITY_OPS.md).

### Staff sign-in and two-step (S6)

- **Email-first.** `POST /auth/staff/login` takes email + password; the workspace comes from the host, an explicit slug, or the email (up to 20 workspaces; a chooser when there are several). Every step after the password is a single-use `auth_challenges` row (token stored hashed, 5 attempts, short TTL): no session exists until the last step.
- **Reset and confirmation links are email-first too.** One link per ISP of that email, each naming its ISP. The answer and its timing are the same whether or not an account exists. A password that is right for one ISP does not count as a failure at the others.
- **One self-registered ISP per confirmed owner email.** A second sign-up looks normal on the page, but its owner gets an email pointing to the ISP they have, and it stays closed until NetPort presses **Allow second ISP** on its page (`POST /platform/tenants/:id/allow-second-isp`). Closed ISPs count until erased. Unconfirmed emails never count, and staff and customers are not limited. A shared phone is only shown to NetPort. ISPs that NetPort creates itself are not limited.
- **Factors.** TOTP (RFC 6238, SHA-1/6 digits/30 s, ±1 step, a step is never accepted twice; secret encrypted per tenant) and WebAuthn passkeys (`@simplewebauthn/server`, RP ID = the tenant base domain or the ISP's custom host, origin checked against the CORS allow-list). 10 recovery codes, SHA-256 hashed, single use; signing in with one sends an email.
- **Who must.** Platform owners always. Staff who are the owner or hold `payments.approve`, `payments.refund`, any `settings.*` part, `staff.manage`, `roles.manage`, `payments.export`, `compliance.export`, `credentials.reveal`, `network.manage` or `network.updates` (or everyone, if the ISP sets `auth.staffMfa = 'all'`): 3-day grace (none for an ISP's owner) from the first sign-in that needed it, then enrolment is part of sign-in. The last factor of a required user can't be removed. Adding the first factor needs the password; later ones need step-up.
- **Step-up.** `@RequireStepUp()` routes answer `403 STEP_UP_REQUIRED` unless the session's last second factor is under 5 minutes old; the console prompts and retries. Five wrong step-up attempts revoke the session family.
- **Sessions.** Each sign-in records methods, MFA and step-up times. Users list and end their own sessions; `staff.manage` can sign a teammate out everywhere or reset their two-step (not their own, not the owner's: the owner's goes through NetPort support). New-device sign-ins send an email. Suspending staff revokes their sessions.
- **Subscriber temporary passwords** (sent by SMS, never shown to staff) set `must_change_password`; until changed, the API only serves `/auth/*` (`403 PASSWORD_CHANGE_REQUIRED`).
- **Service passwords** are shown only with `credentials.reveal` + a reason + step-up, and each view is audited (`credentials.reveal`, reason in metadata, never the secret).

### Automatic sign-out

| Who | Without activity | At most |
|---|---|---|
| NetPort platform team | 15 minutes | 12 hours |
| ISP staff, technicians included | 30 minutes | 24 hours |
| Customers | no limit | 90 days |
| Resellers | no limit | `REFRESH_TOKEN_TTL_DAYS` since the last use |

- The limits are in `backend/src/config/session-limits.ts`; a value that makes no sense stops the API from starting. The server checks them on every request and every renewal, with the database's clock.
- **Activity is a person using the page** (mouse, keys, touch). The web app reports it at most once a minute with `POST /auth/activity`, and says how long ago it was. Requests, renewals and live updates do not count, so an untouched open tab is signed out.
- A minute ahead a question appears in every open tab; using one tab keeps all of them signed in. Five minutes before the longest sign-in ends there is a warning to save work. After signing in again people return to the page they were on. A computer that slept past the limit is signed out on waking, so a form open at that moment is lost.
- Without a connection the page warns, then clears the screen when the time is up.
- Support visits keep their own shorter limit, and keep the platform tab that opened them signed in.
- **Sign-ins from before this release** go on. Their longest time counts from the release, and the time without activity from when the new page first loads. A tab still running the old page cannot report activity: someone who signs in on it is signed out after the time without activity, and gets the new page on the next load.

- Live updates stop within about a minute of a sign-in ending (`LiveService.endSignedOut`).

### Suspended customers

- **Suspended for not paying**: may sign in, only to see what they owe, pay and contact the ISP. The list of open routes is `backend/src/auth/pay-only.rules.ts`, checked by the global guard; everything else answers 403 `PAY_ONLY`. A new customer route is closed to them until it is added there and in `test/route-policies.e2e-spec.ts`.
- **Suspended for abuse, another reason, or with no recorded reason**: cannot sign in by password, code, reset link or set-password link, and open sessions end at the next request. The answer `ACCOUNT_SUSPENDED` is given only after a correct password, code or link, so a stranger learns nothing. A payment does not lift abuse or another reason.

### Continue with Google (ISP staff)

- Off unless `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` are set; see `docs/GOOGLE_SIGN_IN.md`. Authorization code with PKCE, state and nonce; only `openid email profile`; one return address, on the API.
- Each trip is a row in `google_sign_ins`, one use, ten minutes. It is tied to the browser by an httpOnly cookie and to the page by a secret only that page has; the address bar carries one-time codes, never a token. People return only to an address the API already trusts, checked again on the way back.
- The ID token must be RS256, signed with Google's published key, for our client, from Google, in date, with our nonce. Google's permanent account id is stored in `external_identities`, never Google's tokens.
- Never joined by email. Connecting needs a fresh check of identity; two-step sign-in, lockout, suspension and the ISP choice still apply.

### Private notes on tickets

Notes between staff are in their own table, `ticket_notes`. Only the staff view of a ticket reads it, so customer screens, messages, webhooks, the public API and the assistant have nothing to leak. A note does not change the ticket: it does not count as a reply and the customer is not told. Comments from before are not notes and stay visible to the customer.

### Outbound calls and SMS gateways (S7)

- **SSRF guard** (`src/common/outbound.ts`). ISP-configured connectors may only call `https://` hosts with no credentials in the URL. Private, loopback, link-local, CGNAT, multicast, reserved, documentation and IPv6 ULA ranges are refused, including IPv4-mapped IPv6. The check runs again on the address actually connected to (a DNS lookup hook), so DNS rebinding can't reach the internal network. No redirects, no proxy, 10 s timeout, 64 KB reply cap. `OUTBOUND_ALLOW_PRIVATE` relaxes this for tests only and is refused in production.
- **Connector specs** are validated (zod, 8 KB). The host can't contain placeholders, hop-by-hop/host headers are refused, values can't add line breaks to headers, and success is read by path and exact value (no user regex, so no ReDoS).
- **Gateway keys** are encrypted with the tenant as AAD, write-only (never returned; a reply that echoes a key is masked before it is shown or logged), and changing them needs step-up. Adding or deleting a gateway needs step-up; changing how one connects un-verifies and switches it off.
- **Webhook addresses** (replies, delivery reports) carry a 32-byte random token per gateway, stored hashed (looked up by hash) and encrypted for display; unknown tokens get 404. NetPort's shared sender uses `SMS_INBOUND_TOKEN`, compared in constant time. Throttled per IP; only GET/POST.
- **No double send**: each SMS has one key; a unique index on sent rows stops a retried job or a second worker from sending again.
- **Consent**: promotions are filtered in the query (opt-in only); every change is an append-only `marketing_consent_events` row with source and actor. Staff changes need `customers.edit` and a note, and are audited.
- **Incidents**: subscribers and Wi-Fi visitors only ever see the public message (never titles, routers or causes). Seeing outages needs `network.view`, `network.incidents` or `tickets.view`; acting needs `network.incidents`; settings need `settings.rules`.

### Compensation, field jobs and router updates (S8)

- **Maker-checker**: compensation above the ISP's limit needs `compensation.approve` and is refused for whoever planned or asked for it (`MAKER_CHECKER`). Planners (`compensation.manage`) can't approve; approvers can see but not plan. The list of customers and the total are frozen when it's sent for approval, so what's approved is what's applied. Changing the rules needs `settings.rules`.
- **Idempotent apply**: one grant per customer per run and per outage (unique indexes); each grant is applied in its own transaction under a row lock with a status guard, so a retried or duplicated job can't give twice.
- **Job photos** are private: magic-byte checked (JPEG/PNG/WebP only, 5 MB) and redrawn as a JPEG of at most 2,000 pixels, which drops location and any hidden data, stored under `private/<tenant>/…` (signed S3 reads when S3 is on), served only through `/jobs/:id/photos/:n` to staff who can see the job, with `nosniff`. Never on the public uploads route.
- **Sign-off codes**: 6 digits, stored as a SHA-256 of job id + code, compared in constant time, 30-minute life, 5 tries then locked, one per minute, sent as a sign-in-class SMS. Technicians with only `jobs.work` see only their own jobs.
- **Router updates**: starting or resuming a rollout needs `network.updates` and a second factor in the last five minutes. NetPort never changes the major version (v6 → v7) and installs only the version that was planned (if MikroTik's channel moves on, that router fails rather than install something unreviewed). The setup script's API user group gains `reboot` (needed to install); it still has no `policy` (user management) or `sensitive` (secrets). Release info comes from MikroTik's public feed (`ROUTEROS_RELEASES_URL`) and is stored platform-wide; it carries no tenant data.

### Support assistant, WhatsApp and inbox (S9)

- **Off switch.** NetPort's owner can stop all AI at once (Platform → Assistant credit). It is checked before every call to the model, holds after a restart, and waiting chats go to a person.
- **The model never decides access.** Tools run on the server for the customer verified in that chat; the model passes no customer ID. Until then, account tools return an error. A WhatsApp number on the account verifies it; otherwise a one-time code goes to the phone on file (max 3 codes per chat).
- Login details go only by SMS to the phone on the account, never into the chat or to the model. Payment prompts: 3 per chat, limits counted inside a single reply too.
- When a person takes a chat over, a reply still being written by the assistant is dropped. Failures, refusals, empty answers and crashed workers all end in the Inbox, never in silence.
- WhatsApp webhooks need a valid `X-Hub-Signature-256` (app secret, over the raw body); messages are deduplicated by Meta's message ID. WhatsApp tokens and ISP Anthropic keys are encrypted at rest and never returned by the API.
- `/public/twa/<slug>.json` and `assetlinks.json` are public by design and hold no secrets. Android signing keys live only in GitHub secrets.

### Support access, status pages and hub cache (S10)

- NetPort support can't open an ISP's console without a **grant** from its owner (1–24 hours, step-up). In an outage a platform owner can open one for 2 hours without waiting; the ISP's owner is emailed at once and can end it.
- A support session is a short-lived access token with no refresh token. The grant is checked on **every request**, so ending it works immediately. Platform owners confirm their second factor to enter.
- What support may do is an allow-list (`support-access.rules.ts`): read pages, and with *repair* a few line fixes. Never settings, staff, roles, money, saved passwords, exports or bulk messages. New write routes are closed to support by default.
- Entering, leaving, each area viewed and every action are in the ISP's own audit log under the support person's name.
- Public status pages show only confirmed, customer-facing outages: no internal titles, router names or causes. An ISP's page is off until it turns it on.
- **Router agent token**: can read the logins of that router's own paid-up customers (needed for survival mode). Treat a stolen router as a leak of those passwords: remove it in NetPort, which ends the token.
- **Hub cache**: holds recent logins, encrypted with a key derived from `HUB_CONTROL_TOKEN`. Change the token and delete the `hub-cache` volume if a hub may be compromised.

## Permissions

Staff routes use **AND** of `@RequirePermissions(...)`. Privilege escalation (granting codes you lack) and owner-protected staff rows are rejected server-side.

- **Settings in parts** (0065): `settings.brand`, `.payments`, `.app`, `.messages`, `.rules`. The old `settings.manage` was replaced by all five in every role that had it, and the server still reads a leftover `settings.manage` as all five, also for the two-step rule.
- `test/role-matrix.e2e-spec.ts` signs in as each ready-made role and checks every staff address, every page and the important buttons against what the role may do. A new page or permission must be added there.
- **Many customers at once** needs `customers.bulk` **and** the permission for the change itself (`customers.edit`, `.extend`, `.suspend`, `broadcasts.send`). Above 50 customers, or when days are given away, somebody else approves; the only person who could may approve it themselves, and the log says so. What is confirmed is the previewed list: if anyone in it changed, it is refused (`BULK_PREVIEW_OLD`).
- **Moving house**: a customer sees and changes only their own move; the fee they agree to is sent back and must equal the offer. Staff need `requests.manage`, and `jobs.manage` to book.

## Money

- Subscriber M-Pesa settles **100% to ISP Paybill/Till** — NetPort never pools collections.
- Bank: **ISP receiving details + staff approve / statement match** only — never collect subscriber bank credentials or card PAN.
- SaaS fees are separate KES invoices to the ISP.
- Refunds / reversals are **maker-checker**.
- Daraja credentials, BYO AT keys, and router passwords encrypted AES-256-GCM (`DATA_ENCRYPTION_KEY`).
- **AAD:** `encryptSecret(plain, tenantId)` calls `setAAD(tenantId)`. When tenant is unavailable, AAD is the documented global string `netport:global` (`GLOBAL_ENCRYPTION_AAD`).
- **Migration:** `decryptSecret(payload, tenantId)` tries tenant AAD → global AAD → no AAD (legacy pre-AAD ciphertext), then the previous key if `DATA_ENCRYPTION_KEY_PREVIOUS` is set. Re-saving a secret upgrades it to tenant-bound AAD.
- One OAuth token per shortcode, Redis lock (new token invalidates old).

### Tax invoices (eTIMS)

- **Hidden means not there.** One SQL function, `tax_open(isp)`, decides who sees them. For anyone else the addresses give the same 404 as an address that does not exist, and `tax.*` is missing from their session, roles and permission list. Menus, guides, search and the data download do not mention it.
- Only NetPort's **owner** moves the stage, allows an ISP, or approves a seller's first real invoice; each asks for the second step again and is written to `tax_stage_log`, which cannot be changed.
- The provider's key is encrypted for its ISP, shown as its last four characters only, and refused when its KRA PIN is not the one filled in. Saving, removing it and switching on or off ask for the second step again.
- The provider's callback (`/webhooks/tax/:token`) carries no trust: it only makes us ask the provider sooner. What counts is the answer to our own question.
- **Never twice:** a payment can have one invoice (`unique (seller, source_key)`). Before sending we write that the outcome is unknown, and after a lost answer we look the number up before sending again.
- An accepted invoice cannot be changed or deleted in the database (`tax_document_kept`). Only a credit note corrects it.
- The printed code to scan is drawn only for an https address under `kra.go.ke`.

## Records that are never changed

Migration `0058_money_records.sql`. The database refuses these, also for the server's own user:

- **Change or delete**: `customer_credits`, `payment_events`, `audit_logs`, `tenant_message_ledger`, `assistant_ledger`, `service_extensions` (and, from earlier, `payment_decisions`, `reseller_wallet_ledger`, `equipment_collection_events`).
- **Delete**: `payments`, `invoices`, `reversal_requests`, `mpesa_callbacks`, `platform_invoices`, `platform_payments`.

Correct a mistake with a new line. Exceptions: erasing a whole ISP (the erase job names it in `app.erase_isp`; logged as `isp.removed`), and undoing an import within a day for lines without a payment (logged). A person signed in as the database owner can change one line after `select set_config('app.records_unlock', 'why', true)` in the same transaction; write down why in the audit log.

The activity log has one opening: `erase_old_activity(n)` (migration `0062_record_keeping.sql`). The database itself checks that the owner switched the rule on, that the line is older than 2 years and that its ISP has no open legal hold.

**Emergency switch-off**: the two commands at the top of the migration file. It stays off, also after a release, until someone runs the two commands that switch it on.

A payment, bill, credit or package also cannot point at a customer or payment of another ISP (`same_isp_links`).

## How long records are kept

`RetentionService` runs every day. Three rules are **off** until NetPort's owner switches them on under Policies & records, where each shows how much it would remove: closed tickets after 3 years, the record of sent messages after 2 years, the activity log after 2 years. Money tables are never in a rule (`MONEY_TABLES`, tested).

A **legal hold** (`legal_holds`) stops every erasing job: for one customer (set by the ISP, permission `settings.rules`) or a whole ISP (set by NetPort's owner). Every new job that deletes or empties records must use `notHeld()` from `src/common/legal-hold.ts`. An ISP is never erased while it or one of its customers has an open hold.

`TENANT_ERASURE_ENABLED` stays off until the owner decides otherwise.

## HTTP hardening

Helmet, CORS allowlist (+ optional tenant subdomain), Zod validation, Redis throttling, audit interceptor, pagination caps, request ids.

## Callbacks

Webhook paths: `/webhooks/lnm/...` (no forbidden Daraja path tokens). The address holds a secret token, so it is never shown in the console, returned by the API or written to logs.
`MPESA_CALLBACK_IP_ALLOWLIST` empty = accept + log warning (pilot). Non-empty = **fail closed** (non-allowlisted IPs ignored; still HTTP 200 Accepted so Daraja does not retry). Always reconcile via STK query / pull / statement CSV.

## Request bodies

- 64 KB before sign-in, 256 KB normally. Only a signed-in person can send more (imports and statements 6 MB, documents 1 MB).
- Compressed bodies are refused (415). Nothing that calls us needs them, and unpacking has been a way to crash Express (CVE-2026-111181).
- Uploaded PDF and Word files are read in a separate worker with a memory and time limit. Logos are checked by their bytes and size in pixels (read from the header before decoding), then redrawn, so nothing but the picture is stored; SVG is refused.

## OTP privacy

`POST /auth/otp/request` returns the same body for known and unknown accounts (`destinationHint` always `null`). Delivery failures are logged only — never `OTP_DELIVERY_FAILED` (existence oracle). Login / verify copy must not claim the code was sent.

## Limits that hold under attack and behind shared addresses

- Failed sign-ins and one-time code tries are counted inside the database, so guesses sent at the same moment each count.
- Rate limits count per signed-in person, then per account or device at an address, with a higher ceiling per address (`src/common/throttle`). One address can serve a whole ISP behind CGNAT. If Redis is away they are counted in memory per instance.
- Every query has a time limit. A database that is down or frozen gives `503 TEMPORARILY_UNAVAILABLE` with `Retry-After`, not a hanging request.
- New tables with a required `tenant_id` must use the policy `tenant_id >= app_rls_lo() AND tenant_id <= app_rls_hi()`; a test fails otherwise. The older `bypass OR …` form made every ISP's queries read all ISPs' rows.

## Found and fixed in the December 2026 attack test

We attacked a local copy as a stranger, a subscriber, a weak staff member, a reseller and a rival ISP. Two test files keep it that way: `backend/test/pentest-sweep.e2e-spec.ts` (every route, with another ISP's ids and with every wrong role) and `backend/test/pentest.e2e-spec.ts` (targeted attacks).

| Was possible | Now |
| --- | --- |
| On the Wi-Fi page, typing someone's number could spend their credit | A code sent to that number comes first |
| Flooding a phone with M-Pesa prompts | At most 5 unpaid prompts per phone in 10 minutes, per ISP |
| Guessing authenticator codes by restarting the sign-in | Wrong codes lock the account, and parallel guesses each count |
| Adding another company's domain before them | A DNS TXT record must prove ownership |
| A crafted Word, PDF or HTML file freezing the server | Linear parser, separate worker, hard limits |
| Staff resetting two-step sign-in of, or giving roles to, people above them | Refused |
| Old sessions surviving a password change; old reset links still working | Both end at once |
| A session from one ISP's site used on another's | Refused |
| Setup links and tokens readable in logs | Removed from logged addresses |

Between ISPs no leak was found. **No system is hack-proof**: this was our own test of our own code. An independent one is still needed ([PEN_TEST_SCOPE.md](./PEN_TEST_SCOPE.md)).
