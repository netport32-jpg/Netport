# M-Pesa (Daraja) — implementation notes

Aligned with `docs/research/MPESA_DARAJA.md` and owner decisions.

## Settlement

Subscriber payments settle to the **ISP's** Paybill or Till. NetPort never holds or pools customer funds. Platform SaaS fees use a separate NetPort Paybill.

## Modes (`collectionMode`)

| Mode | Behaviour |
| --- | --- |
| `instructions_only` | Show Paybill/Till + account; claim / statement / staff approval |
| `c2b_confirmation` | C2B confirm webhook auto-matches Paybill BillRef |
| `stk_live` | STK push + query sweeper |

Prefer **Paybill** in onboarding copy (auto-matchable C2B). Till requires store/HO shortcode **and** till number (BusinessShortCode ≠ PartyB).

## Matching

| Flow | Match key |
| --- | --- |
| STK | `CheckoutRequestID` (never MSISDN — masked since Mar 2026) |
| Paybill C2B | Normalised `AccountReference` / BillRef (≤12, prefer ≤10) |
| Till Buy Goods (menu) | **Suspense queue** — cannot auto-match |

## Callbacks

```
POST /webhooks/lnm/stk/:token
POST /webhooks/lnm/c2b/:token/validate
POST /webhooks/lnm/c2b/:token/confirm
```

No Safaricom retries → BullMQ: STK query schedule, optional Pull Transactions, statement CSV import.

## Ledger rules

- Partial payment → **customer credit**, no service extend
- Full invoice covered → extend subscription
- Overpay → credit
- Idempotent upsert on receipt / checkout id

## Credentials

- `credentialMode=tenant_app`: encrypted Consumer Key/Secret/Passkey per collection account
- `credentialMode=platform_app`: NetPort Daraja app (`MPESA_PLATFORM_*`)
- Redis token cache per shortcode with mint lock

## When a callback is lost

Safaricom sends each callback once. NetPort recovers without staff in these cases:

| What happened | What NetPort does |
| --- | --- |
| Callback arrived, then the database failed | The callback is stored with its account. The sweep (every 5 minutes) processes `received`/`error` rows again for 3 days, up to 12 tries. Crediting is idempotent. |
| STK callback never arrived | Status is asked at 45 s, 2, 5 and 15 minutes. From 90 s on, "paid" from Safaricom credits the payment. A late callback or C2B confirmation only adds the M-Pesa code. |
| M-Pesa was down past the 16-minute limit | The payment shows as expired and is asked about again for 24 hours. |
| API was down when a customer paid the Paybill directly | **Not recovered automatically.** Import the Org statement CSV, or staff allocate the code. Safaricom's Pull Transactions API covers the last 48 hours and is the next thing to build. |
