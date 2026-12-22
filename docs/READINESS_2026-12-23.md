# NetPort readiness report: 23 December 2026

Live: frontend https://netport.vercel.app (Vercel), API https://netport-api.onrender.com (Render). Migrations up to 0041 apply on the next deploy (0040 is already in production).
Checks before each push: backend type check, 304 backend unit tests, 123 frontend tests, a production build, and lint with no errors.

This report replaces [READINESS_2026-12-22.md](READINESS_2026-12-22.md). It covers everything shipped since then.

## Shipped since the last report

| Area | What changed |
|---|---|
| Online payments per ISP | Paystack, Flutterwave, Pesapal, PayPal (in USD at the ISP's rate), Stripe and DPO Pay, each with the ISP's own keys. A payment is credited only after the provider's own API confirms it. Webhooks and the return page only trigger that check. |
| Other ways to pay | 23 kinds the ISP can list (Airtel Money, T-Kash, bank paybills, PesaLink, Wise, Sendwave, Western Union, USDT, cash at the office…). Customers see the details and send their transaction code for staff to approve. |
| M-Pesa account form | Dialogs now fit the screen and scroll, so long forms can be saved. |
| Developer API | `POST /v1/customers` and `POST /v1/payments` (staff approve by default; the `payments:credit` scope credits at once; `Idempotency-Key` prevents duplicates). |
| Ratings | One counted vote per customer per staff member. Only ratings from customers that person really served count. On-the-spot ratings are marked, and a high share of them is flagged. |
| Phone notifications | Web Push in the customer app, an unread count on the bell and on the app icon, and a "turn on alerts" prompt. |
| Redis errors | Each server used about 34 Redis connections; it now uses 7. During deploys, old and new servers together went over the free plan's limit, and Redis cut connections for about 2 minutes. Verified in production: no errors during the fix's deploy. |
| **SMS resale (today)** | ISPs pay **KES 0.60** per SMS instead of KES 1 (everyone on the old default moved down automatically). Bigger top-ups get extra SMS: 3% from KES 1,000, 6% from 5,000, 10% from 10,000. NetPort's own providers (Texin, TalkSasa or any preset) are tried in the order you set, with automatic failover and Africa's Talking as the last resort. A provider that fails 3 times in a row rests for 5 minutes. Every message records what it cost NetPort. |
| **Assistant credit (today)** | ISPs buy it themselves with M-Pesa, card or bank, and it is credited automatically once payment is confirmed. Bonus: 2% from KES 2,000, 5% from 5,000, 8% from 10,000. The default markup is now 1.5× the model price (was 1.25×). |
| **Profit view (today)** | Platform console → SMS credits: revenue, cost and profit for SMS and AI, by provider and by ISP, plus cash received for credits. |
| **WhatsApp providers (today)** | Besides Meta directly, ISPs can connect a number they already have at **360dialog** (we set its webhook automatically) or **Twilio** (signed webhooks; the ISP pastes one link into Twilio). |
| **Payment complaints in the assistant (today)** | New tool for "I paid but it didn't reflect". It checks the M-Pesa code, asks M-Pesa again about prompts still waiting, and links a payment sent with a wrong account number for staff to approve. Otherwise it files a claim and a high-priority ticket. If the code is on another customer's account, a person takes over (and the bot never says whose). The customer is texted when the payment is credited. |
| **Logos (today)** | The server has no S3 bucket, so uploads were saved to Render's temporary disk and **deleted on every deploy**. They are now stored in the database. Settings shows the logo as a picture with Replace/Remove, not its address. |

## How the money works (SMS and AI)

1. NetPort buys SMS in bulk from Texin or TalkSasa (enter each one's price per SMS on the providers screen) and AI from the model provider.
2. The ISP tops up from its dashboard. The amount comes from the price the platform owner set (default KES 0.60 per SMS; AI is 1 credit = KES 0.01) plus any bonus. Credits land the moment M-Pesa, Paystack or an approved transfer confirms it.
3. Every SMS and every AI reply is deducted from the ISP's own balance, atomically. At zero:
   - Marketing and broadcast SMS are refused.
   - Sign-in codes fail quietly.
   - The assistant hands chats to the team.
   Low-balance emails go out before that happens.
4. ISPs see the details:
   - SMS: their ledger and delivery log.
   - AI: daily spend, tokens, and cost per chat the assistant resolved.
5. You see revenue minus what each provider charged, per ISP.

**Why this doesn't feel exploitative:**
- KES 0.60 is below the KES 0.80–1.00 ISPs usually pay retail, so they save money from day one.
- The bonuses reward prepaying instead of punishing small buyers.
- AI at 1.5× is a few shillings per conversation.

**Your margin at KES 0.25 cost:**
- KES 0.35 per SMS (58%).
- Even with the full 10% bonus, it stays above 50%.

**Rough AI cost:** a typical 5-message support chat on Haiku uses a few US tenths of a cent of model time, which is under KES 1 to the ISP after markup. Check the real figure on the Assistant page (cost per resolved chat) once traffic flows.

## WhatsApp: how the bot connects

- **Does it need Twilio or similar?** No. The cheapest route is Meta's WhatsApp Cloud API directly, which NetPort already supports with Embedded Signup: the ISP clicks "Connect with Meta", picks its number, and Meta bills the ISP's own business.
  - 360dialog adds a flat monthly fee.
  - Twilio adds about US$0.005 per message each way.
  - Both are now options for ISPs whose number is already there.
- **What Meta charges in Kenya (from 1 Oct 2026, per press reports; confirm on Meta's rate card):** 1,000 replies per number per month are free, then about KSh 0.52 per reply. Messages the business starts (reminders, promotions) cost more. Meta bills the ISP directly, not NetPort.
- **⚠ Action needed for "Connect with Meta":**
  1. Production has no Meta app settings (`META_APP_ID`, `META_APP_SECRET`, `META_ES_CONFIG_ID`, `META_WEBHOOK_VERIFY_TOKEN`), so that button is hidden.
  2. To switch it on, create a Meta app with WhatsApp, finish business verification and Tech Provider onboarding, then set those four values on Render.
  3. Until then, ISPs can connect through 360dialog or Twilio.
- **What the bot does with complaints:**
  - It doesn't just answer questions. It runs diagnostics, checks area outages, sends M-Pesa prompts, texts receipts and logins, opens tickets, books technicians, and now resolves payment complaints.
  - Anything financial beyond that (refunds, credits, disputes) goes to a person with a note.

## Ready for ISPs now
- Everything listed as ready in the 22 December report
- Online payment providers and other ways to pay (worth one real payment per provider)
- Buying SMS and assistant credit, with the new prices and bonuses
- Phone notifications in the customer app

## Not ready, or needing a live test first
- **One real payment per online provider:** the adapters follow each provider's API docs and pass unit tests, but no real money has gone through Flutterwave, Pesapal, PayPal, Stripe or DPO yet.
- **NetPort's SMS providers:** none are added yet. Add Texin and TalkSasa under Platform → SMS credits with their real prices, and press **Test** on each. Until then, resold SMS go through Africa's Talking, with its cost recorded at KES 0.80 (change `PLATFORM_SMS_FALLBACK_COST_KES` if your rate differs).
- **WhatsApp:**
  - Meta needs the app set-up above.
  - 360dialog and Twilio follow their docs and have not had a live message yet.
  - Replies more than 24 hours after a customer's last message need approved templates, which aren't built yet.
- **Push notifications on a real phone:** the server side is verified. Test on an installed app on Android and iPhone (iOS needs the app added to the home screen).
- **QuickBooks / Xero sync and KRA eTIMS:** not built (CSV exports work).

## Operations notes
- **⚠ Database expiry:** the production Postgres (netport-db) is on Render's free plan, which **expires on 21 January 2027**. Render deletes free databases soon after they expire, taking every ISP's data with them. Upgrade it to a paid plan (from about US$6 a month) before then; the upgrade keeps the data and the connection settings.
- **Redis:** fixed (see above). The free Key Value plan is enough at 7 connections per server.
- **Uploads:** stored in Postgres while there is no S3 bucket. Logos and job photos are small. If photo volume grows, add an S3-compatible bucket (`S3_BUCKET`, keys and `S3_PUBLIC_BASE_URL`) and new files go there.
- **Logos uploaded before this deploy** were on the temporary disk and are gone; ISPs need to upload them once more.
- **Logo links are safe to be public:** they appear on the login page and invoices anyway. The route only serves `tenants/<id>/logo-<24 random hex>.png|jpg|webp`, checks file types by their first bytes, never serves SVG, sends `nosniff` and a sandbox CSP, and blocks path tricks. Probes against production returned 404.
