# Pricing unit economics (pilot honesty)

_Internal note for founders and pilot pricing. Figures are indicative Kenya 2026 costs — re-check before publishing._

## What we charge the ISP (from 24 December 2026)

| | Price | Notes |
| --- | --- | --- |
| Hotspot | 3% of online hotspot sales | cash, vouchers and reseller sales left out |
| PPPoE | KES 25 per active customer a month | active = a paid package at any time in the month |
| Minimum | KES 500 in a month with activity | in the terms and billing page, not on the price cards |
| Custom | agreed, above 10,000 customers | set on the ISP's page |

- 14-day free trial, no card, nothing upfront; billed monthly after use on the ISP's own date. How it works: [SAAS_BILLING.md](./SAAS_BILLING.md).
- Example: 300 PPPoE customers and KES 60,000 of hotspot sales cost KES 9,300 (7,500 + 1,800).
- The sections below were worked out on 20 December 2026 with the earlier three-plan prices (Starter / Growth / Pro). The cost figures still hold; the revenue figures don't.

## Cost stack (order of magnitude)

| Cost | Rough signal | Notes |
| --- | --- | --- |
| **Africa’s Talking SMS** | ~KES **0.80**/SMS Safaricom basic (AT list) | Charge ISP **per segment** (≈160 GSM-7 chars = 1 segment). Suggest **AT cost + 20–30%** or a flat **KES 1.00–1.20**/segment so OTP + renewals don’t eat the SaaS margin. |
| **Render** (API + worker + Postgres + Redis) | Often **USD 25–85+/mo** combined for a serious pilot | No Free tier for M-Pesa callbacks (spin-down loses payments). |
| **Vercel** (SPA) | Hobby free → Pro if custom domains / bandwidth grow | Frontend only; no secrets in `VITE_*`. |
| **VPN hub / GenieACS VPS** | **USD 5–20+/mo** small VPS | Required for live MikroTik/TR-069; Render cannot host TUN/WireGuard. |
| **AT sender ID** (once) | Safaricom+Airtel bundle often **~KES 14k** | Platform sender for pilot; ISP branded sender later. |

## What NetPort is worth, what it costs, what to charge (reviewed 20 December 2026)

Every figure comes from `node scripts/pricing-model.mjs`. The assumptions are at the top of that file. They are **our estimates, not measurements**: replace them with real numbers from the first five ISPs.

**Worth to the ISP**: customers who stay online without paying (2% of homes at KES 2,000), hotspot money lost to shared codes (5%), and staff time on matching payments and answering "is it down?" (3 minutes a payment, KES 300 an hour).

**Cost to us**: support time (1.5 to 8 hours a month by size, KES 350 an hour), servers (KES 0.60 per home) and Paystack (1.5%).

| ISP | Homes | Hotspot sales | Worth a month | Pays today | Recommended | Costs us | Left for us |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Small | 80 | 20,000 | 5,600 | 2,500 | **2,500** | 600 | 1,900 |
| Middle | 300 | 40,000 | 19,200 | 6,800 | **8,500** | 1,200 | 7,300 |
| Large | 800 | 60,000 | 48,900 | 17,200 | **20,000** | 2,200 | 17,800 |
| Very large | 2,500 | 150,000 | 151,000 | 48,000 | **53,750** | 5,100 | 48,600 |

The ISP keeps more than half of what NetPort saves it at every size. That is the argument to use when selling.

### What is wrong with today's plans

Growth is cheaper than Starter from about 200 homes, although it gives more. ISPs will move up to pay less. The limits on Starter (3 routers, 1 site) also block exactly the growing ISPs we want.

### Recommended price list (not live: needs the owner's decision)

| | Standard | Pro |
| --- | --- | --- |
| Home customers | KES 25 up to 500, then 20 up to 2,000, then 15 | KES 5 more per home |
| Hotspot sales | 2.5% | 2.5% |
| Monthly minimum | **KES 1,500** | **KES 7,500** |
| Limits | None on routers, sites or staff | None |
| Adds | Everything except the Pro list | WhatsApp, assistant, own Android app, no NetPort name |

- **One-off help with moving**: KES 10,000 when we do the import and router set-up (about a day's work). Free if they do it themselves, or pay for a year.
- **Pay for a year, get two months free.** It brings cash forward when it matters most.
- SMS and assistant credit stay separate, with the markup we have.
- Prices exclude 16% VAT. VAT registration is compulsory above KES 5 million of sales a year: ask the accountant before then.
- The billing engine has one volume step per plan (`volume`). The two-step rate above needs a small change there before it can go live.

### Break-even

Average ISP (40% small, 40% middle, 15% large, 5% very large) pays KES 10,088 and leaves KES 8,788.

| Who is paid | A month | Break-even, today's prices | Break-even, recommended | 30% profit, recommended |
| --- | --- | --- | --- | --- |
| Founder alone (KES 80,000) | 139,000 | 19 ISPs | **16 ISPs** | 25 ISPs |
| Founder, support person, developer | 402,750 | 55 ISPs | **46 ISPs** | 70 ISPs |

**If we are wrong:** ISPs half this size means 87 ISPs for the team of three; support taking twice as long means 52; both together means 108. The size of the ISPs matters far more than the price, so spend selling time on ISPs with 200 homes or more.

**The market is not endless.** Kenya had 2.84 million fixed internet subscriptions in June 2026 (Communications Authority). Safaricom, Jamii, Wananchi and Poa hold about three quarters of them. Roughly 690,000 are left for everyone else, so 10% of those is about 70,000 homes, or KES 1.4 to 1.7 million a month. Hotspot users come on top.

## Related

- `docs/COMMS.md` — SMS segments + markup
- `docs/PRODUCT_ADVICE.md` — flat vs % collections
- `docs/research/COMPLIANCE_KENYA.md` — CBK / NPS context
- `src/config/pricing.ts` — catalogue tiers
