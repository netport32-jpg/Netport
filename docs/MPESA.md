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
| Till Buy Goods (menu) | Waits under **Unmatched payments**: cannot auto-match |
| Till prompt credited by a status check, code arrives later | The code goes to that payment when it is the only prompt that fits by Till, amount, phone and time. If others could fit, or the phone is hidden, it waits under **Possible repeats** |
| Staff credit a payment, and the customer already has an equal one without a code (25 days either side) | Refused until staff answer: the same payment (nothing is added, the code goes to the earlier one) or a separate one. The answer is kept with their name |

## Callbacks

```
POST /webhooks/lnm/stk/:token
POST /webhooks/lnm/c2b/:token/validate
POST /webhooks/lnm/c2b/:token/confirm
```

No Safaricom retries → BullMQ: STK query schedule, optional Pull Transactions, statement upload.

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
| API was down when a customer paid the Paybill directly | With "Find missed payments" on, M-Pesa is asked every 15 minutes (see below). Otherwise upload the statement. |

## Statement upload

Payments → Import statement (`payments.import`). CSV or Excel is read in the browser and sent as text; pasting works too.

- `POST /payments/statements/preview` saves nothing. `POST /payments/statements/import` works everything out again from the file, one short transaction per line, and needs a fresh identity check. Both use `StatementImportService.decide`.
- Money out, fees, failed and zero lines are counted and left out. Lines that cannot be read are listed with the line number of the file. Limits: 5 MB and 5,000 payments per file.
- `statement_imports` and `statement_import_lines` keep who imported which file (SHA-256 of its rows) and what every line did. The same file again is allowed and changes nothing that is recorded.
- A restart in the middle marks the import as stopped after 10 minutes. Importing the file again finishes it.
- **Undo**: one person asks, another approves (the only person at an ISP may do both). Each credit the import made gets a linked reversal; payments left without a customer are withdrawn; nothing is deleted, no SMS is sent and internet time already given stays. Codes are released, so the right statement can record them again. Payments that were refunded, decided by staff or claimed since are kept, with the reason.
- **Differences** compares the file with what is recorded now, for its period (15 minutes at each edge are left out) and its Paybill or Till.

## Find missed payments (Pull Transactions)

Off by default, per Paybill or Till: Settings → Payments. Safaricom must approve it first. **Not verified against real M-Pesa**: only tested with stubs.

- Switching on registers the short code (`/pulltransactions/v1/register`). Then the payment sweep asks `/pulltransactions/v1/query` every 15 minutes.
- Payments that are new go through `MpesaCallbacksService`, as if M-Pesa had sent them: each code is credited once and a late callback changes nothing. If the same customer has an equal payment without a code, staff decide.
- M-Pesa answers for 48 hours. A longer gap is shown until a statement that covers it is imported.
- Not clear from Safaricom's documentation, so handled both ways: the field that holds the list, whether times are Kenyan or UTC (each question overlaps 3.5 hours), and whether `OffSetValue` counts payments or pages. Check these with the first real account.
