# Pricing unit economics (pilot honesty)

_Internal note for founders and pilot pricing. Figures are indicative Kenya 2026 costs — re-check before publishing._

## What we charge the ISP (December 2026)

| Plan | Home customers (active that month) | Hotspot sales | Monthly minimum | Limits |
| --- | --- | --- | --- | --- |
| Starter | KES 25 each | 2.5% | KES 1,000 | 500 customers, 3 routers, 3 staff, 1 site |
| Growth | KES 20 each, KES 15 above 1,500 | 2% | KES 5,000 | none |
| Pro | KES 25 each, KES 20 above 1,500 | 2% | KES 15,000 | none; WhatsApp, assistant, own Android app, no NetPort name |

- 30-day free trial with up to 50 active customers, no card.
- The hotspot share is a separate NetPort invoice line on the 1st of the month. Money still settles in the ISP's own Paybill; NetPort never touches it. Hotspot operators have no stable "subscriber" to count, so a share of sales is the fairer unit for them, and it is how Kenyan hotspot billers usually charge.
- Assumptions to revisit after the first ten ISPs: the Growth and Pro minimums, Pro's per-customer rate and Starter's 500 cap. The planned "switch guarantee" (matching a competitor's invoice) is left out until there is a process for checking invoices.
- Worked example: 300 home customers and KES 60,000 hotspot sales cost KES 9,000 on Starter (7,500 + 1,500), KES 7,200 on Growth (6,000 + 1,200, above the minimum) and KES 15,000 on Pro (the minimum). The landing page calculator uses the same formula (`tierFeeKes` in `src/config/pricing.ts`; server side `computePlatformFeeKes`).

## Cost stack (order of magnitude)

| Cost | Rough signal | Notes |
| --- | --- | --- |
| **Africa’s Talking SMS** | ~KES **0.80**/SMS Safaricom basic (AT list) | Charge ISP **per segment** (≈160 GSM-7 chars = 1 segment). Suggest **AT cost + 20–30%** or a flat **KES 1.00–1.20**/segment so OTP + renewals don’t eat the SaaS margin. |
| **Render** (API + worker + Postgres + Redis) | Often **USD 25–85+/mo** combined for a serious pilot | No Free tier for M-Pesa callbacks (spin-down loses payments). |
| **Vercel** (SPA) | Hobby free → Pro if custom domains / bandwidth grow | Frontend only; no secrets in `VITE_*`. |
| **VPN hub / GenieACS VPS** | **USD 5–20+/mo** small VPS | Required for live MikroTik/TR-069; Render cannot host TUN/WireGuard. |
| **AT sender ID** (once) | Safaricom+Airtel bundle often **~KES 14k** | Platform sender for pilot; ISP branded sender later. |

## Break-even sketch (about KES 20 to 25 per customer)

Assume fixed infra ≈ **KES 15,000–40,000/mo** (Render + Vercel Pro + small VPS, FX-dependent) and SMS billed through with thin markup.

| Active subs | SaaS @ KES 25 | After ~KES 25k fixed | Notes |
| --- | --- | --- | --- |
| 100 | 2,500 | Loss | White-glove pilot / learning |
| 500 | 12,500 | Still tight | SMS + support dominate |
| 1,000 | 25,000 | Near break-even | Viable if SMS is pass-through + markup |
| 2,000+ | 50,000+ | Profitable zone | If churn and support stay controlled |

**Conclusion for pilot:** Prefer **flat or per-active-subscriber**. Do **not** sell “X% of all M-Pesa collections” as the headline model. Meter SMS separately (or include a small SMS allowance then overage). Revisit % only with Kenyan counsel and only as an optional SaaS invoice line — never as a skim of the Paybill.

## Related

- `docs/COMMS.md` — SMS segments + markup
- `docs/PRODUCT_ADVICE.md` — flat vs % collections
- `docs/research/COMPLIANCE_KENYA.md` — CBK / NPS context
- `src/config/pricing.ts` — catalogue tiers
