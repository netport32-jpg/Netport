# NetPort readiness report: 22 December 2026

Live: frontend https://netport.vercel.app (Vercel), API https://netport-api.onrender.com (Render). Migrations up to 0036 are applied in production.
Checks before each push: backend type check, 277 backend unit tests, 123 frontend tests, a production build, and lint on every changed file.

## Shipped today

| Area | What ISPs get |
|---|---|
| Activity log | Filters for the last hour, today, yesterday, 7, 30 or 90 days, or your own dates. |
| Customer locations | The home location is saved at the technician's install check-in, from the customer's phone, or from a staff pin. Customers appear on the fibre map, green when online and red when offline. |
| Outage grouping | "Problem areas" groups customers who are offline together, by serving splitter or by neighbourhood (about 1 km), with tickets from the last 24 hours. Customer names show only to staff allowed to find customers. |
| Staff numbers | Every staff member has a per-ISP number. Field members can be added by name only: they get no sign-in and take no seat. Sign-in can be given later. |
| Ratings | In the app, customers rate the people who helped them recently, or search by name or staff number. |
| Team performance | A table with search, a department filter and 9 sort orders (top or lowest performers, best rated, most installs, fastest…), 25 rows per page, CSV export and a details panel. The report query was rewritten as grouped queries with new indexes, so it scales to hundreds of staff. |
| SMS gateways | Texin, TalkSasa, MobileSasa, SMS Leopard, Mobitech and HostPinnacle, alongside the existing ones and the generic HTTP connector. |
| Invoices & quotes | Line items, VAT-exempt lines, print or save as PDF, quote → invoice, INV-/QUO- numbering per ISP, voiding (numbers are never reused). |
| Expenses & VAT | NetPort plan and SMS payments, plus costs the ISP records, by period and category, with CSV export. VAT settings (rate, inclusive or exclusive prices, KRA PIN, invoice footer). Every subscriber invoice now records its VAT, and the page shows output VAT against input VAT. |
| Brand fonts | 14 fonts for headings and text. They are self-hosted and loaded only when chosen: no Google Fonts, no tracking, no change to the content security policy. |
| Terms & privacy | The ISP writes its own terms and privacy policy, publishes versions, and can require acceptance. Subscribers must accept each new version, and the time is recorded. Public /terms and /privacy pages. |
| What's New | Notes for this week's releases, an unread count on the bell, and a one-time pop-up when a new release arrives (checked every 15 minutes while the console is open). The monthly email digest is unchanged. |

## Ready for ISPs now
- Sign-up, onboarding, staff invites, roles and permissions (RBAC), MFA, the activity log
- Customers, packages, billing cycles, subscriber invoices (now with VAT), the customer app and installable PWAs
- M-Pesa (Daraja STK and C2B), manual and bank payments, Paystack collection per ISP (Settings → Payments)
- MikroTik onboarding, PPPoE and hotspot access control, vouchers, resellers, outage detection and compensation
- Tickets, inbox, broadcasts, templates, SMS through Africa's Talking (verified) and the ISP's own gateways
- Reports, team performance, the fibre map and equipment
- Invoices and quotes, expenses, VAT, fonts, terms and acceptance (new today; worth a run-through on a test ISP)

## Not ready, or needing a live test first
- **New SMS gateways:** these presets follow each provider's public docs. TalkSasa's docs are only available inside its dashboard, so treat it as unverified until one real SMS is sent. Do the same for each new gateway: Settings → Messages → Send test.
- **Onfon, Beem and Bongo Live:** their docs could not be read. Use the generic HTTP connector for now.
- **More payment providers** (Pesapal, Flutterwave, Airtel Money direct): not built. Each needs a sandbox account to build and test against.
- **QuickBooks / Xero sync:** not built. The CSV exports (payments, expenses, team) open in QuickBooks, Xero and Excel. A direct sync is worth doing once ISPs ask for it.
- **Developer API:** now live (Settings → Developers). It has API keys with scopes and 300 requests/min per key; /v1 for customers, plans, payments, invoices and tickets; and signed webhooks for payments, customer changes and tickets, retried for about 3 days, with a delivery log. Not covered yet: creating customers, recording payments or suspending through the API. Those still need the dashboard.
- **KRA eTIMS e-invoicing:** invoices show VAT and the KRA PIN, but they are not sent to eTIMS. Registered ISPs still file through their own eTIMS tool.

## Answers to your questions
- **Can MikroTik / PPPoE give locations?** No. Routers and PPPoE know the site and the device MAC address, not GPS coordinates. Locations come from the technician's check-in at install (saved once, automatically), the customer's phone, or a staff pin. "How many went offline" is the Problem areas panel.
- **Is the database affected?** The new columns and tables are indexed for the queries that use them. The location area is a generated column, so no PostGIS is needed. Every new table is isolated per ISP by database row-level security (RLS), and the new queries also filter by ISP explicitly.
- **Speed:** the team report now groups rows in one pass instead of one query per person. Lists are paged (25–100 rows). Fonts and pages load on demand.

## Operations notes
- **Redis `read ECONNRESET` errors:** these repeat every 15–45 seconds and were happening before today's work. The likely cause is the Redis free tier dropping idle connections. Queues reconnect by themselves, but upgrading Redis or adding a keep-alive would quiet the logs.
- **Render Postgres IP allowlist:** it is empty, so database tools outside Render can't connect. Add an address only if you want direct access.
