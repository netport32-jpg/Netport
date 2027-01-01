# Security operations — SaaS owner guide

What NetPort monitors, what you see in the console, and what to do when something looks wrong.

## Already in place

| Control | Where |
| --- | --- |
| Helmet, CORS allowlist, Zod bodies, Redis rate limits, request IDs | API (`app.setup`, ThrottlerGuard) |
| JWT access + httpOnly refresh rotation | Auth / sessions |
| Argon2id passwords; SMS OTP hashed + TTL + attempt/send caps | Auth |
| OTP anti-enumeration | Identical request response; no delivery-failure existence leak |
| Brute-force lockout | Staff + platform: **5 failures → 15 min lock** |
| Captcha | `CAPTCHA_PROVIDER=none\|turnstile` — shown on public forms when enabled; see SECURITY.md |
| Secrets at rest | Daraja / BYO AT / router passwords — **AES-256-GCM + tenant AAD** (`DATA_ENCRYPTION_KEY`) |
| Tenant isolation | Shared Postgres + **RLS**; runtime role `netport_app` **NOBYPASSRLS** |
| M-Pesa webhooks | Per-account token in URL; optional IP allowlist (fail-closed when set) |
| Audit log | Tenant + platform scopes |
| Outbound alerts | `AlertsService` → email (`ALERT_EMAIL_TO`) + optional SMS (`ALERT_SMS_TO`) |
| CI | `.github/workflows/ci.yml` — frontend lint/tsc/build; backend lint/tsc/tests |

## Outbound alerts

Set `ALERT_EMAIL_TO` (comma-separated) to your ops inbox. Uses platform SMTP (`EMAIL_PROVIDER=smtp`). Optional `ALERT_SMS_TO` (E.164) for critical pages via the platform SMS provider.

| Hook | When |
| --- | --- |
| `noteSecurityEvent` | Signs of an attack among the `security.*` audit writes; emails on burst (`ALERT_SECURITY_BURST_THRESHOLD` in `ALERT_SECURITY_BURST_WINDOW_SECONDS`) |
| `noteStkFailure` | STK push/query failures; emails on spike (`ALERT_STK_FAILURE_*`) |
| `noteSmsCreditLow` | Call when AT balance / an ISP's message balance is low (billing agent hook) |
| `notify` | Generic alert for anything else |

One fault is told once, then once more when it is over; an urgent one goes to a second person when nobody confirms it. Without `ALERT_EMAIL_TO` and `ALERT_SMS_TO`, alerts are only logged. Who is told, the full list and how to test it: [ALERTS.md](./ALERTS.md).

Console remains available: **`/platform/security`** (`GET /platform/security`).

## Security events

| Action | Meaning |
| --- | --- |
| `security.login_failed` | Wrong password (staff or platform). Burst = credential stuffing. |
| `security.account_locked` | Hit lockout threshold (5 failures). |
| `security.login_blocked` | Tried again after too many wrong passwords. |
| `security.webhook_anomaly` | Daraja callback with unknown/invalid webhook token (probe or misconfig). |

## What we do **not** store

- Subscriber **bank username/password** or **card PAN** — Kenyan bank bill pay is instructions + reference; staff match statements.
- NetPort never holds subscriber M-Pesa settlement funds.

## DDoS / edge

Application rate limits are a soft line. For volumetric DDoS and bot floods:

1. Put **Cloudflare** (or equivalent) in front of Vercel + the Render API hostname.
2. Rely on **Render / Vercel** platform protections.
3. Enable **Turnstile** on staff/platform login (`CAPTCHA_PROVIDER=turnstile` + secrets). Steps: [ENV_SETUP_GUIDELINES.md](./ENV_SETUP_GUIDELINES.md), step 9.

See [DEPLOYMENT.md](./DEPLOYMENT.md).

## Incident checklist (owner)

For a real incident follow [SECURITY_INCIDENT.md](./SECURITY_INCIDENT.md). This is the short daily check.

1. Open `/platform/security` — note volume, IPs, tenants; check alert email.
2. If login burst: confirm `security.login_blocked` appears; enable Turnstile; temporarily tighten Cloudflare WAF / challenge.
3. If webhook anomalies: rotate collection-account webhook tokens if leaked; verify Daraja callback URLs; confirm `MPESA_CALLBACK_IP_ALLOWLIST`.
4. If tenant compromise suspected: suspend staff user, rotate Daraja credentials (re-save → new AAD ciphertext), review tenant audit log.
5. Record outcome in the platform audit / your runbook.

## Threats to act on now

- **MikroTik routers are being broken into** (since September 2026, through SSH open to the internet: CVE-2026-86060 with CVE-2026-67279). Every router needs RouterOS 7.24.3, or 7.23.6 long-term, or newer. The update centre marks older ones as a security update. Tell each ISP to close SSH, Winbox, WebFig and the bandwidth test to the internet; NetPort doesn't need them. After an attack, reset the router and change its passwords; don't restore a full backup.
- **Hijacked npm packages.** `.npmrc` refuses releases younger than 7 days (needs npm 11.10 or newer), GitHub Actions are pinned to exact commits, and `npm ci` installs only what is in the lock file. Never run `npm install` on a server.
- **The GitHub repository is public.** It holds no keys, but it shows attackers how everything works. Make it private.
- **M-Pesa callbacks are not signed by Safaricom.** Ask Daraja support for their current sending addresses and set `MPESA_CALLBACK_IP_ALLOWLIST`. Lists found online are unofficial. Until then the secret address and the amount checks are the protection.
- **Same people, same passwords.** Two-step sign-in is forced for owners; also turn it on for GitHub, Render, Vercel, the domain registrar, email, Safaricom and Paystack. Losing the registrar or email account loses everything else.

## External penetration test

Scope, staging setup and booking steps: [PEN_TEST_SCOPE.md](./PEN_TEST_SCOPE.md). `public/.well-known/security.txt` tells researchers where to report; renew its `Expires` date each year.

## Related

- [SECURITY.md](./SECURITY.md) — model
- [RUNBOOK.md](./RUNBOOK.md) — ops
- [DEPLOYMENT.md](./DEPLOYMENT.md) — topology + Cloudflare + DB roles + backups
