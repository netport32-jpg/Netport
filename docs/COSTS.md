# What it costs to test, pilot and run NetPort

Prices checked in December 2026 from the providers' pages or, where marked, from third-party sources. Prices change: confirm each one before paying. Shillings use **KES 130 = USD 1**.

## The short answer

| Stage | When | Monthly | One-off |
| --- | --- | --- | --- |
| **1. Test** | Now, no customers | **about KES 900** (one small server) | Domain, about KES 1,000–1,500 a year |
| **2. Pilot** | 1–3 ISPs trying it, mostly free | **about KES 4,500** | Same |
| **3. Production** | First paying ISPs | **about KES 11,000–14,000** | ODPC registration KES 8,000; SMS sender ID about KES 8,700 |

**Break-even in production:** about 12 ISPs on the Starter minimum (KES 1,000 each), or 2 ISPs with 300 home customers each (300 × KES 25 = KES 7,500 each). SMS credits and AI credits are resold with a markup, so they pay for themselves.

---

## Stage 1. Test (no customers): about KES 900 a month

Everything on **one small server** with the `docker-compose.yml` already in the repository (API, worker, Postgres, Redis), plus the router hub from `hub/` on the same machine.

| Item | Choice | Cost |
| --- | --- | --- |
| Server | Hetzner Cloud CX23 (2 vCPU, 4 GB RAM) | about €5.49 a month (third-party price after Hetzner's 2026 increase) |
| Web app | Vercel **Hobby** | Free. Allowed while you are testing, not once you charge ISPs |
| Email | Resend free plan | Free: 3,000 emails a month, 100 a day |
| File storage | Cloudflare R2 | Free up to 10 GB |
| Bot check | Cloudflare Turnstile | Free |
| M-Pesa | Daraja **sandbox** | Free |
| Card payments | Paystack **test mode** | Free |
| SMS | Africa's Talking **sandbox**, or `SMS_PROVIDER=console` (codes printed in the log) | Free |
| Maps | OpenStreetMap tiles (default) | Free for light testing |
| AI assistant | Off, or Claude with a USD 5 spend limit | USD 0–5 |

**Trade-off:** one server is one point of failure, and you run backups yourself. That is fine for testing. Don't put a paying ISP on it.

## Stage 2. Pilot with 1–3 friendly ISPs: about KES 4,500 a month

Same layout as production, at the smallest sizes, so nothing changes when you grow.

| Item | Choice | Cost a month |
| --- | --- | --- |
| API (with the queue workers inside it: `RUN_WORKERS_IN_WEB=true`) | Render web service, Starter | USD 7 |
| Database | Render Postgres Basic-256mb | USD 6, plus storage at about USD 0.30 per GB |
| Redis | Render Key Value Starter | USD 10 (third-party price) |
| Router hub | One VPS in Nairobi (Truehost Kenya Cloud VPS 1, 1 GB) | KES 1,400 on a 3-year prepay (more if billed monthly) |
| Web app | Vercel Hobby, while the pilot is free for the ISPs | Free |
| Everything else | As in stage 1, with real SMS and real M-Pesa | Pay as you use |

About USD 23 (KES 3,000) plus KES 1,400 for the hub.

**Real-money testing:** a few KES 10 M-Pesa payments and a few hundred shillings of SMS. Africa's Talking is pay-as-you-go: third-party guides put Kenyan SMS at roughly KES 0.40–1.00 each, so ask Africa's Talking for your rate.

## Stage 3. Production (first paying ISPs): about KES 11,000–14,000 a month

| Item | Choice | Cost a month | Why not cheaper |
| --- | --- | --- | --- |
| Web app | Vercel **Pro** | USD 20 | Hobby is for non-commercial use only |
| API | Render Starter | USD 7 | Always on; free services sleep |
| Worker (separate) | Render Starter | USD 7 | Payments keep confirming while the API restarts |
| Database | Render Postgres Basic-1gb (as in `render.yaml`) | USD 19 plus storage | Room for daily backups and growth |
| Redis | Render Key Value Starter | USD 10 | Queues must never lose a job |
| Nightly backup | Render cron (in `render.yaml`) | Cents | Off-site copy in R2 |
| Router hubs | **Two** small VPSs in Nairobi, from **different** providers | KES 1,400–2,800 each | If one is down, routers use the other and customers stay online |
| Email | Resend free, then Pro (USD 20 for 50,000) when you pass 3,000 a month | 0–20 USD | |
| Storage | Cloudflare R2 | Free to 10 GB, then USD 0.015 per GB | |
| Maps | MapTiler key (free tier, then paid) | 0 at first | OpenStreetMap's own tiles are not for production use |

About USD 63 (KES 8,200) plus KES 2,800–5,600 for the two hubs.

### Costs that pay for themselves

| Item | Rate | Who pays |
| --- | --- | --- |
| SMS | Pay as you go | ISPs buy SMS credits from you with a markup (Billing → SMS credits) |
| AI assistant | Per use | ISPs buy assistant credit with a 25% markup (`ASSISTANT_MARKUP`), or bring their own key |
| Paystack | 1.5% for M-Pesa, 2.9% for local cards, 3.8% for international cards | Taken from what ISPs pay **you**; allow for it in your prices |
| M-Pesa (Daraja) | The API is free; your Paybill or Till has Safaricom's normal business tariff | Taken from what ISPs pay you |

### One-off and yearly costs

| Item | Cost | Notes |
| --- | --- | --- |
| Domain (`.co.ke`) | about KES 1,000–2,500 a year | Watch the renewal price, not just the first-year price |
| ODPC registration | KES 4,000 for each role, valid 2 years (micro and small businesses) | NetPort is both a controller and a processor, so about KES 8,000 |
| SMS sender ID (Safaricom and Airtel) | about KES 8,700 (third-party figure) | Until then, messages come from a shared number |
| Business registration, KRA PIN | Small government fees | eCitizen / BRS |
| Lawyer review of the Terms and Privacy pages | Get 2–3 quotes | Do this before the first paying ISP |
| Penetration test | Get quotes | Before you have many ISPs; `docs/PEN_TEST_SCOPE.md` is ready |

## When to spend more

| Sign | Upgrade |
| --- | --- |
| Database over about 70% of memory or storage | Next Render Postgres size |
| API slow at busy times (renewal evenings, the 1st) | Render Standard, or a second API instance |
| More than about 300 routers on one hub | A third hub |
| Over 3,000 emails a month | Resend Pro |

## What not to save money on

- **Two hubs in production.** One hub means every ISP's customers depend on one server.
- **Paid, always-on Render services.** Free services sleep, and an M-Pesa confirmation arriving while it sleeps can be late.
- **Backups**, tested once by restoring into a scratch database.
- **Vercel Pro** once you charge ISPs: it is a condition of Vercel's terms.

## Sources

- Render pricing: https://render.com/pricing
- Vercel Hobby plan: https://vercel.com/docs/plans/hobby
- Hetzner 2026 prices (third party): https://northflank.com/blog/hetzner-cloud-server-price-increases
- Truehost Kenya VPS: https://truehost.co.ke/vps-hosting
- Paystack Kenya pricing: https://paystack.com/ke/pricing
- Resend pricing: https://resend.com/pricing
- Cloudflare R2 pricing: https://developers.cloudflare.com/r2/pricing/
- Africa's Talking and Kenyan SMS prices (third party): https://sent.dm/resources/kenya-sms-pricing
- ODPC registration fees: https://www.odpc.go.ke/wp-content/uploads/2025/07/Data-Controllers-360-Degrees-Compliance-Requirements.-Z-Card.pdf
