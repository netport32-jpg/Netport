# External penetration test: scope and booking pack

Send this to the testing firm. **Not booked yet**: choosing the firm, the dates and the contract is for the owner.

## Book

1. Ask two or three firms for a quote using the scope below (grey-box web/API test, about 8–10 tester days, plus a retest).
2. Sign their rules of engagement and an NDA. Tell Render, Vercel and the VPS host if their terms ask for it.
3. Prepare the staging setup below a week before the start.
4. Put the report's findings in the tracker. Fix high and critical ones before opening general sign-up, then book the retest.

## In scope

| Area | What to test hardest |
| --- | --- |
| **Tenant isolation** | ISP A reading or changing anything of ISP B: every ID in a path or body, exports, search, files, WebSocket/polling, host and `X-Tenant-Slug`/`X-Tenant-Host` headers, custom domains. |
| **Sign-in** | Staff and platform password + two-step (TOTP, passkeys, recovery codes), step-up, session renewal and revocation, subscriber password and SMS code, resellers, invitations, password reset, account lockout, enumeration. |
| **Support access** | Opening an ISP console without a grant, after it ended, beyond "look" or "repair", reading passwords or exports, escaping the audit trail. |
| **Roles** | A limited staff role reaching money, settings, staff or router actions; granting permissions one lacks. |
| **Money** | M-Pesa callbacks (forged, replayed, wrong shortcode or amount), payment claims, credits, refunds and compensation approvals (maker-checker), vouchers, reseller wallet races, NetPort's own invoices. |
| **Public pages** | Wi-Fi portal, voucher login, `/public/*`, status pages, referral links, pay links: abuse of unauthenticated endpoints and rate limits. |
| **Routers and hub** | Onboarding commands and one-time tokens, router agent token, hub control API (SSRF into the tunnel, command injection), RADIUS endpoints, the hub's cached logins. |
| **Assistant and WhatsApp** | Prompt injection to reach another customer's data or trigger a payment prompt, webhook signatures, media. |
| **Uploads and imports** | CSV/Excel import, router config discovery, logos, bank statements: parsing, stored XSS, spreadsheet formulas. |

## Out of scope

Denial of service and load testing; social engineering of staff or ISPs; physical access; Safaricom, Meta, Anthropic, Render, Vercel and SMS providers themselves; production ISPs and real subscribers.

## Staging setup to hand over

- A separate deployment with its own database and keys. **No real customer data**, Daraja sandbox, console SMS, its own WhatsApp test number and Anthropic key with a low cap.
- One hub VPS and one CHR (RouterOS v7) connected to it.
- Two ISPs, each with an owner, one account per built-in role, two subscribers and one reseller; one platform owner. Send passwords through the firm's secure channel, not by email.
- Source code access (read-only) if the firm offers a code-assisted test: it finds more in the same days.
- The testers' IP addresses, so security alerts can be told apart from a real attack. Do **not** switch off rate limits or lockouts globally; give the testers a second environment if they get in the way.

## Background for the testers

[SECURITY.md](./SECURITY.md) (model), [API.md](./API.md) and [_routes.md](./_routes.md) (every route with its access rule), [ROUTERS.md](./ROUTERS.md), [../hub/README.md](../hub/README.md).

## Known and accepted

- Wi-Fi page devices are recognised by MAC address, which can be copied; paid time is also tied to a login and device limits.
- While NetPort can't be reached, a router lets paid-up customers in from a saved list and can't see a suspension made in that window.
- A router's agent token can read the logins of that router's own customers (the router needs them to let people in).

## Reporting a problem outside the test

`/.well-known/security.txt` points to the support address. Reply within two working days.
