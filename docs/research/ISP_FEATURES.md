# ISP Billing/CRM Features & Pricing — Research for NetPort

_Last researched: 23 Nov 2026. FX used: **USD 1 ≈ KES 130**._

## 0. TL;DR

- The Kenyan market has **commoditised the core**. Every serious local product has M-Pesa STK + paybill/till auto-reconnect, MikroTik PPPoE + hotspot, auto-disconnect on expiry, vouchers, and SMS. Pricing has converged on **KES 25 per active PPPoE user/month + 3% of hotspot revenue, KES 500 monthly minimum**.
- NetPort cannot win on billing basics alone. It needs **parity on basics**, plus clear differentiation on **customer care**: a subscriber self-service app, tickets with SLA, outage notices, real Wi-Fi password change, technician jobs, and WhatsApp. The existing product direction is there.
- **Onboarding friction is the real battleground.** The winners configure the MikroTik for the ISP (one pasted script), import existing subscribers straight from the router, and charge no setup fee.

## 1. What the market offers (2026)

| Capability | Local KE players (Bitwave, Centipid, Netily, CleverNetworks, eBillio, Jasiyo, Pawa, Metron, Wave) | Splynx | UISP (CRM) | Sonar |
| --- | --- | --- | --- | --- |
| M-Pesa STK + Paybill/Till auto-reconnect | Yes (core) | Via add-ons/partners | No native | No (US) |
| MikroTik PPPoE + hotspot + vouchers | Yes | Yes | Partial (Ubiquiti-centric) | Partial |
| RADIUS / API control | Both (see ROUTER_CONTROL.md) | RADIUS | Shaping/suspend | Yes |
| TR-069 / ACS | CleverNetworks, Iterative | Add-on USD 0.10/device | No | Partners |
| SMS + WhatsApp alerts | SMS everywhere; WhatsApp in CleverNetworks and others | Yes | Email/SMS | Yes |
| Customer portal / app | Basic portal | Portal + apps | Portal | Portal |
| Ticketing / field techs | Rare / basic | Full + tech app | Basic | Full |
| Bank paybill reconciliation | Some (CleverNetworks "Bank paybill", eBillio B2B auto-settle) | — | — | — |
| eTIMS | Rarely advertised | No | No | No |

## 2. Feature ranking for pilot ISP onboarding

The ranking is by "will a pilot ISP refuse to switch without it?".

### P0 — Must have for launch (blocking for pilots)

1. **M-Pesa collection with auto-allocation + auto-reconnect.** STK from the portal/SMS link, and C2B paybill by account number. Partial payments become credit; surplus becomes credit; reconnect within about 30 s. Competitors advertise "under 30 seconds". (See MPESA_DARAJA.md.)
2. **Prepaid expiry billing.** Most Kenyan home ISPs bill **prepaid monthly with an expiry date**, not postpaid invoices. Each payment extends `expires_at`, with a grace period and pro-rata/plan change rules.
3. **PPPoE suspend/restore on expiry**, with walled-garden redirect, report-only mode, and quiet hours. (See ROUTER_CONTROL.md.)
4. **Subscriber import.** **Import directly from the router** (`/ppp/secret` → subscribers with plan = profile), plus CSV import with column mapping (name, phone, account no., plan, expiry, balance). Migration from a competitor is the norm, not the exception.
5. **Multi-router / multi-site (NAS)** per tenant, with router health (online/offline, last seen).
6. **SMS notifications.** Payment receipt, expiry reminders (T-3 d, T-1 d, expiry day), suspension notice with pay link, OTP. Support a shared NetPort sender ID by default and an ISP-branded sender ID optionally.
7. **Subscriber portal** with SMS-OTP login: status, expiry, balance/credit, pay (STK), payment history/receipts, tickets.
8. **Manual payments.** Record cash/bank transfer, M-Pesa code claim → staff approval, and **M-Pesa statement CSV import** for reconciliation. Bank paybills (e.g. the ISP collects via its bank's paybill) are invisible to the ISP's Daraja app, so manual/statement handling is required.
9. **Staff RBAC + audit log** (owner, admin, finance, support, technician).
10. **Plans/packages** mapped to MikroTik profiles / rate limits (speed, price, validity days).

### P1 — Within 1–3 months of pilot (differentiators and retention)

11. **Hotspot**: vouchers (print/sell), captive portal with STK "Buy Wi-Fi", time/data plans. **Hotspot is a major revenue line for Kenyan ISPs** (competitors price it at 2–3% of revenue). It moves to P0 for any hotspot-heavy pilot.
12. **Tickets with SLA + field technician jobs** (installations, repairs, site surveys; assign, status, photos, customer signature/OTP). This is NetPort's care differentiator.
13. **Outage notifications by site/router.** Auto-detected via the router going offline, or staff-declared; bulk SMS/WhatsApp to affected subscribers; status shown on the portal.
14. **WhatsApp notifications** (utility templates). In Kenya these cost **USD 0.004 ≈ KES 0.52 per delivered utility/auth template**, cheaper than SMS (KES 0.80 on AT basic tier). They need Meta business verification + template approval, and SMS remains the fallback.
15. **Subscriber Wi-Fi password/SSID change** (MikroTik CPE or TR-069), with honest status.
16. **Usage stats**: session uptime, current IP, data used per session/month (from `/ppp/active` + interface counters, or RADIUS accounting later).
17. **Receipts/invoices PDF** with ISP branding. Label them "not a tax invoice" until eTIMS is integrated.
18. **Revenue dashboard**: collections by day/channel, expiring soon, churn, arrears.

### P2 — Later

19. **KRA eTIMS invoices** via a certified integrator API (Risiti Platform API, ProTax, etc.), per-ISP credentials. Required for ISPs' tax compliance (see COMPLIANCE_KENYA.md), but pilots currently operate without it in their billing tool. Offer it as a paid add-on.
20. Referral programme (credit for referrer and referee), vouchers/campaigns (already modelled in core).
21. RADIUS mode, TR-069 ACS at scale, OLT integration (Huawei/ZTE GPON).
22. Auto-pay via M-Pesa Ratiba (commercial API; 5% capped at KES 5 per execution).
23. Accounting exports (QuickBooks/Zoho/Xero), inventory (CPEs, ONTs).
24. Native mobile app. A PWA is enough until then.

### What subscribers expect (2026)

Pay by M-Pesa without dialing a paybill; be back online in seconds; get an SMS/WhatsApp receipt; get a reminder before expiry; report a fault and see progress; know when an outage is the ISP's fault; change Wi-Fi password themselves.

### What ISP owners expect

Zero manual reconnects; nobody stays online unpaid; see today's collections; fast setup without touching RouterOS; no money passing through a third party (settlement to their own paybill/till); and pricing that scales with revenue.

## 3. Competitor pricing scan

| Product | Model | Price | ≈ USD |
| --- | --- | --- | --- |
| Bitwave (KE) | Per PPPoE user + hotspot % | KES 25/user; 3% hotspot; min KES 500; no setup fee; free MikroTik setup | $0.19/user |
| Centipid (KE) | Tiered per user | KES 25 → 20 (>500) → 15 (>1,000); 3% hotspot; min KES 500; 14-day trial | $0.19 → 0.12 |
| CleverNetworks (KE) | Per user + % | KES 25/user; 3% hotspot; min KES 500; one-time onboarding fee; TR-069 included | $0.19 |
| eBillio (KE) | Per user + % | KES 20/user (18 bundled); 2% hotspot; min KES 500 (none for PPPoE-only) | $0.15 |
| Jasiyo (KE) | Per user + % | KES 25; 3%; min KES 1,000; KES 500 assisted setup | $0.19 |
| Netily (KE) | Per user + % | KES 25; 3%; min KES 500; KES 500 setup | $0.19 |
| Ndovu Connect (KE) | Per user + % | KES 25 (min 30 users = KES 1,500); 3% | $0.19 |
| Pawa (KE) | Flat | KES 1,500/mo up to 3,000 customers; +5% if Pawa collects; KES 1,500 setup | $11.5/mo |
| Iterative Billing (Africa, ex-KE) | Per user, capped | $0.135/user capped at $45 (≤500), $90 (≤1,000), $360; 2% hotspot capped; $9 min | — |
| Splynx (global) | Per active sub, banded | $0.55 (≤1,000), $0.44, $0.33, $0.165; **min $255/mo** (400 subs + $35 maintenance) | KES ~33k/mo min |
| Sonar (US) | Per active sub, annual | $1.25 (≤5,000), $1.00, $0.75; ~$500/mo floor | KES ~65k/mo min |
| UISP (Ubiquiti) | Free self-hosted | $0 software; paid cloud hosting; monthly prepaid minimum; no M-Pesa | $0 + ops |

**Takeaway:** global tools are 3–10× more expensive and lack M-Pesa. Local tools sit at KES 25 + 3%. A NetPort price above that requires visible care/ops value.

## 4. Recommended NetPort pricing (KES, billed monthly in arrears to the ISP)

| Tier | Price | Includes |
| --- | --- | --- |
| **Pilot** (first 3 pilot ISPs, 90 days) | **Free** up to 500 active subs, then 50% off for 6 months, in exchange for a case study + weekly feedback | Everything, plus white-glove setup |
| **Standard** | **KES 25 per active PPPoE/static sub** (KES 20 above 500; KES 15 above 1,500) **+ 2.5% of hotspot revenue collected through NetPort**; **minimum KES 1,000/mo** | Unlimited routers, staff seats, portal, tickets, technician jobs, outage notices, M-Pesa STK/C2B, statement import |
| **Add-ons** | SMS at **KES 1.00/SMS** on NetPort's sender ID (AT cost ≈ 0.80), or bring your own Africa's Talking key at no markup; WhatsApp at Meta cost + KES 0.30; **Wi-Fi/TR-069 ACS KES 5 per managed CPE/mo**; **eTIMS KES 3 per fiscalised invoice** (pass-through + margin) | — |
| **Onboarding** | **KES 0** self-serve (pasted script + import); KES 5,000 assisted (MikroTik config, Daraja go-live call, data migration), waived for annual prepay | — |

Definitions and rationale:
- **Active sub** = a subscriber whose service was active at least 1 day in the billing month. This matches competitors and is easy to explain.
- **Match the KES 25 anchor** rather than undercut it. Pilots switch for reliability and care, not for KES 5. Undercut on hotspot (2.5% vs 3%) and on **no setup fee**.
- The **KES 1,000 minimum** (vs 500) reflects higher hosting and support cost per tenant on Render/Vercel. Revisit after the pilots.
- Collect NetPort fees via **NetPort's own Paybill** (STK to the ISP owner) and issue **eTIMS invoices** to ISPs (NetPort's own compliance obligation).
- Hotspot % applies only to revenue NetPort can see (STK/C2B to the ISP's shortcode attributed to hotspot purchases). NetPort never touches the funds; it invoices the ISP afterwards.

## Sources

- Kenyan market comparison (Jul–Oct 2026): https://bitwavetechnologies.com/blog/best-isp-billing-system-kenya-2026 ; https://bitwavetechnologies.com/pricing
- Centipid Kenya: https://centipidbilling.com/kenya
- CleverNetworks: https://clever.co.ke/ispbilling/
- eBillio: https://ebillio.net/
- Iterative Billing vs UISP: https://iterativebilling.com/blog/iterative-billing-vs-uisp
- Splynx pricing: https://splynx.com/pricing/
- Sonar pricing: https://sonar.software/pricing , https://pricingsaas.com/companies/sonar
- UISP hosting FAQ: https://help.uisp.com/hc/en-us/articles/29600863336599-UISP-UISP-Cloud-Hosting-FAQ
- Metron ISP (report-only suspension mode): https://www.metronisp.com/network-aaa
- WhatsApp pricing (Rest of Africa, Oct 2026): https://developers.facebook.com/documentation/business-messaging/whatsapp/pricing , https://www.calypso.so/whatsapp-api-pricing/rest-of-africa , https://sautidesk.com/blog/whatsapp-api-cost-kenya
- Africa's Talking SMS pricing: https://africastalking.com/sms/bulksms
- eTIMS integrator APIs: https://getrisiti.com/ , https://www.protax.co.ke/
