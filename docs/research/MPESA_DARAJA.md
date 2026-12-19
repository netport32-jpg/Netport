# M-Pesa Daraja — Integration Research for NetPort

_Last researched: 23 Nov 2026. Daraja 3.0 portal (launched Nov 2025) lives at `developer.safaricom.co.ke`; API hosts are unchanged._

## 0. TL;DR for builders

1. **Per-tenant credentials, per-tenant token cache.** Each ISP shortcode has exactly one live Daraja app. Requesting a new OAuth token **invalidates the previous one for that app**, so cache one token per tenant in Redis behind a lock.
2. **Since 24 Mar 2026 the payer phone (`MSISDN`) is masked** in C2B v2 (and, per integrators, in STK callbacks), e.g. `2547 ***** 126`. Never identify a payer by phone from a callback. STK: match on `CheckoutRequestID`. Paybill C2B: match on `BillRefNumber`. **Till C2B has no account reference at all**, so those payments land in a suspense queue.
3. **Daraja does not retry callbacks.** If NetPort's endpoint is down, Safaricom logs a 503 and discards the result. Reconciliation jobs (STK Query, Transaction Status, Pull Transactions, statement import) are mandatory.
4. **C2B URLs are registered once per shortcode in production.** If a pilot ISP already uses another billing system, registering NetPort's URLs means deleting theirs (two Business Admin/Manager approvals). Plan the cut-over.
5. **Callback URLs must not contain** `mpesa`, `m-pesa`, `safaricom`, `exe`, `exec`, `cmd`, `sql`, or `query` (any case). They must be HTTPS in production, with no ngrok/mockbin/requestbin.
6. `AccountReference` (STK) is at most **12 chars**; `TransactionDesc` at most **13**; C2B `BillRefNumber` at most **20**. Design subscriber account numbers at **≤10 alphanumeric chars**.

## 1. Base URLs

| Environment | Base URL |
| --- | --- |
| Sandbox | `https://sandbox.safaricom.co.ke` |
| Production | `https://api.safaricom.co.ke` |
| Portal (apps, Go Live, URL management) | `https://developer.safaricom.co.ke` (`/dashboard/myapps`, `/dashboard/golive`, `/dashboard/urlmanagement`) |
| M-Pesa Org portal (statements, operators) | `https://org.ke.m-pesa.com` |

Sandbox test data: STK shortcode `174379`, test MSISDN `254708374149`. The passkey comes from the simulator test credentials. Sandbox STK test funds are auto-reversed at 06:00 the next day. A single app can hold C2B **or** B2C, not both.

## 2. Endpoints

| API | Method + path | Notes |
| --- | --- | --- |
| OAuth | `GET /oauth/v1/generate?grant_type=client_credentials` | `Authorization: Basic base64(key:secret)`. Response: `{access_token, expires_in: "3599"}`. **A new token invalidates the previous one.** |
| STK Push (M-Pesa Express) | `POST /mpesa/stkpush/v1/processrequest` | Async; returns `CheckoutRequestID` in about 1 s |
| STK Query | `POST /mpesa/stkpushquery/v1/query` | Same auth fields + `CheckoutRequestID` |
| C2B Register URL | `POST /mpesa/c2b/v2/registerurl` | v2 everywhere (v1 hashed MSISDN with SHA-256; v2 masks it) |
| C2B Simulate | `POST /mpesa/c2b/v2/simulate` | Sandbox only |
| Transaction Status | `POST /mpesa/transactionstatus/v1/query` | Initiator-based, async result to `ResultURL` |
| Reversal | `POST /mpesa/reversal/v1/request` | Initiator-based; works for C2B/STK receipts, not B2C |
| Account Balance | `POST /mpesa/accountbalance/v1/query` | Initiator-based |
| Pull Transactions register | `POST /pulltransactions/v1/register` | One-time per shortcode, production only |
| Pull Transactions query | `POST /pulltransactions/v1/query` | Last **48 h** only, paged via `OffSetValue` |

Expired-token errors are not always 401: STK returns HTTP 404 `404.001.03`, C2B returns `400.003.01`, Account Balance returns `401.002.01`. On "Invalid Access Token", refresh once and retry.

## 3. STK Push

### 3.1 Request

```json
{
  "BusinessShortCode": "174379",
  "Password": "base64(BusinessShortCode + Passkey + Timestamp)",
  "Timestamp": "20261123110500",
  "TransactionType": "CustomerPayBillOnline",
  "Amount": 1500,
  "PartyA": "254712345678",
  "PartyB": "174379",
  "PhoneNumber": "254712345678",
  "CallBackURL": "https://api.netport.co.ke/v1/pay/cb/stk/<tenantId>/<secret>",
  "AccountReference": "A10234",
  "TransactionDesc": "Internet"
}
```

- **Timestamp** is `YYYYMMDDHHmmss`. Generate it in **EAT (UTC+3)**, and use the same value in the body and in the Password. A mismatch gives `500.001.1001 Wrong credentials`.
- **Amount**: whole KES only, 1–250,000.
- **Phone**: `2547XXXXXXXX` / `2541XXXXXXXX`, 12 digits, no `+`.

### 3.2 Paybill vs Till (Buy Goods)

| | Paybill | Till (Buy Goods) |
| --- | --- | --- |
| `TransactionType` | `CustomerPayBillOnline` | `CustomerBuyGoodsOnline` |
| `BusinessShortCode` | Paybill number | **Store / Head Office (HO) number** used at Go Live, *not* the till |
| `PartyB` | Paybill number | **Till number** |
| Password shortcode | Paybill | Store/HO number |
| Go Live shortcode | Paybill | Store/HO number (Daraja rejects the till number) |
| Account reference shown to customer | Yes | Prompt shows it, but C2B payments to a till carry **no** `BillRefNumber` |

Getting the till pairing wrong returns result code **2028** ("not permitted according to product assignment").

### 3.3 Synchronous response

`{ MerchantRequestID, CheckoutRequestID: "ws_CO_…", ResponseCode: "0", ResponseDescription, CustomerMessage }`. **Persist `CheckoutRequestID` + tenant + subscriber + amount + phone before returning to the client.** The callback can race you.

### 3.4 Callback payload

```json
{"Body":{"stkCallback":{
  "MerchantRequestID":"29115-34620561-1",
  "CheckoutRequestID":"ws_CO_191220191020363925",
  "ResultCode":0,
  "ResultDesc":"The service request is processed successfully.",
  "CallbackMetadata":{"Item":[
    {"Name":"Amount","Value":1500.00},
    {"Name":"MpesaReceiptNumber","Value":"TKN7RT61SV"},
    {"Name":"TransactionDate","Value":20261123110612},
    {"Name":"PhoneNumber","Value":254712345678}
  ]}}}}
```

`CallbackMetadata` is present **only on success**. `Amount` is a decimal and `TransactionDate` is a number. Treat `PhoneNumber` as possibly masked. Respond `200 {"ResultCode":0,"ResultDesc":"Accepted"}` in under 1 s, then enqueue the work.

### 3.5 Result codes (STK)

| Code | Meaning | NetPort action |
| --- | --- | --- |
| `0` | Paid | Mark paid, store receipt, enqueue allocation + reconnect |
| `1` | Insufficient balance (or declined Fuliza) | Tell user to top up; allow retry |
| `1032` | Cancelled by user **or** prompt timed out (1–3 min) | Allow retry |
| `1037` | "DS timeout user cannot be reached" (phone offline/old SIM, or late reply) | Warn, offer retry; **query before assuming failure** |
| `2001` | Wrong M-Pesa PIN (initiator information invalid) | Allow retry |
| `1019` | Transaction expired | Re-initiate |
| `1001` | Subscriber locked (another USSD/STK session open) | Wait 1–3 min; **one open push per phone** |
| `1025` / `9999` | Error sending push (system, or prompt text over 182 chars) | Retry; keep reference short |
| `2028` | Not permitted per product assignment | Config error (till/store mix-up) — alert tenant admin |
| HTTP `500.003.02` / `500.003.03` | Spike arrest / quota violation | Back off; per-tenant rate limit |

## 4. STK Query

Body: `BusinessShortCode`, `Password`, `Timestamp`, `CheckoutRequestID`. The response has both `ResponseCode` (whether the query was accepted) and `ResultCode`/`ResultDesc` (the payment outcome). Querying too early returns "The transaction is being processed" (`500.001.1001`). Treat that as still pending, not as failure.

**Schedule:** query pending pushes at about 45 s, 2 min, 5 min, and 15 min. After that, fall back to Transaction Status (needs a receipt or `OriginatorConversationID`) or to the Pull/statement reconciliation.

## 5. C2B (customer pays from the M-Pesa menu)

### 5.1 Register URL (v2)

```json
POST /mpesa/c2b/v2/registerurl
{ "ShortCode": "600984", "ResponseType": "Completed",
  "ConfirmationURL": "https://api.netport.co.ke/v1/pay/cb/c2b/confirm/<tenantId>/<secret>",
  "ValidationURL":   "https://api.netport.co.ke/v1/pay/cb/c2b/validate/<tenantId>/<secret>" }
```

- `ResponseType` must be exactly `Completed` or `Cancelled` (sentence case). It decides what happens if the validation URL is unreachable or slow (about 8 s budget). **Use `Completed`**, so a NetPort outage never blocks subscriber payments.
- **External validation is OFF by default.** To enable it, email `apisupport@safaricom.co.ke` / `M-pesabusiness@safaricom.co.ke` (turnaround 6 h–24 working h). NetPort does not need validation at launch, because partial payments become credit.
- **Production registration is one-time.** To change URLs, use Portal → URL Management → delete; this needs **two** approvals from Business Manager/Administrator operators, then re-register. `500.003.1001 "URLs are already registered"` means delete first. "Duplicate notification info" means the URLs are on the old VPN "Broker" aggregator; ask Safaricom to remove them there.
- **If no URLs are registered, payments still complete**, but NetPort never hears about them.

### 5.2 Validation / Confirmation payload (v2)

```json
{ "TransactionType":"Pay Bill", "TransID":"RKL51ZDR4F", "TransTime":"20261123121325",
  "TransAmount":"1500.00", "BusinessShortCode":"600966", "BillRefNumber":"a-10234 ",
  "InvoiceNumber":"", "OrgAccountBalance":"25000.00", "ThirdPartyTransID":"",
  "MSISDN":"2547 ***** 126", "FirstName":"JANE", "MiddleName":"", "LastName":"" }
```

- `TransactionType` is `Pay Bill` or `Buy Goods`.
- **Dedupe on `TransID`.** It equals the STK `MpesaReceiptNumber` for the same payment. A payment arriving through both STK callback and C2B confirmation is **one** payment.
- Normalise `BillRefNumber` before matching: uppercase it and strip everything except `[A-Z0-9]`. Expect typos, blanks, and other people paying for a subscriber.
- Validation reply: `{"ResultCode":"0","ResultDesc":"Accepted"}`. Reject codes are `C2B00011`–`C2B00016` (invalid MSISDN, account, amount, KYC, shortcode, other).
- Confirmation reply: any 200; send `{"ResultCode":0,"ResultDesc":"Success"}`.

### 5.3 Matching rules NetPort should implement

| Source | Primary key | Match to subscriber |
| --- | --- | --- |
| STK callback | `CheckoutRequestID` → stored intent | Exact (intent created by NetPort) |
| C2B Paybill | `TransID` | Normalised `BillRefNumber` = account number, or phone alias the subscriber registered (do not rely on masked MSISDN) |
| C2B Till | `TransID` | **No reference.** Use a heuristic: amount + time window + masked-MSISDN prefix/suffix + registered name. Put it in the **suspense queue for staff approval**, never auto-allocate |
| Bank paybill (e.g. a bank's paybill + ISP account) | — | Not visible via the ISP's Daraja app. Use statement upload or bank API; manual approval |

## 6. Callback security (callbacks are unsigned)

1. **Unguessable per-tenant path secret** (≥128-bit) in every callback URL. Rotate STK URLs freely, since they are per-request. C2B URLs are fixed, so rotating means a URL re-registration.
2. **Source IP allowlist** (defence in depth; Safaricom may change it). The published callback IPs are: `196.201.214.200, 196.201.214.206, 196.201.213.114, 196.201.214.207, 196.201.214.208, 196.201.213.44, 196.201.212.127, 196.201.212.138, 196.201.212.129, 196.201.212.136, 196.201.212.74, 196.201.212.69`. On Render the client IP arrives via `X-Forwarded-For`. Verify which hop is trustworthy in staging logs before enforcing, and **log-only first**.
3. **Ignore unknown `CheckoutRequestID`s** and any `ShortCode` not belonging to the tenant in the path.
4. **Never trust a callback for high-risk actions without corroboration** (e.g. large amounts or first payment from a new tenant). Corroborate via STK Query/Transaction Status, and with the daily statement reconciliation.
5. Do not log full payloads containing names in plain text (personal data under KDPA).

## 7. Initiator-based APIs (Transaction Status, Reversal, Balance)

These need an **API operator** created by the ISP's Business Administrator on `org.ke.m-pesa.com` (Operators → Add → channel API → roles), plus a **SecurityCredential**: the operator password RSA-encrypted with **PKCS#1 v1.5** (not OAEP) using Safaricom's sandbox/production certificate, base64-encoded. Node: `crypto.publicEncrypt({key, padding: RSA_PKCS1_PADDING}, pwd)`.

- **The operator password expires every 90 days.** After expiry you get `2001`, then lockout `8006`. Build a credential-expiry reminder for tenants.
- Transaction Status: `CommandID: "TransactionStatusQuery"`, `TransactionID` (receipt) or `OriginalConversationID`, `PartyA` (shortcode), `IdentifierType: "4"`, `ResultURL`, `QueueTimeOutURL`, `Remarks`, `Occasion`.
- Reversal: `CommandID: "TransactionReversal"`, `TransactionID`, `Amount`, `ReceiverParty` (shortcode), `RecieverIdentifierType: "11"` (Safaricom's spelling), `ResultURL`, `QueueTimeOutURL`, `Remarks`. Results include `R000001` (already reversed) and `R000002` (invalid id). **NetPort should not initiate reversals automatically.** Expose it as an ISP-staff action with 2-person approval, or leave reversals to the ISP on the Org portal (simpler for the PSP perimeter; see `COMPLIANCE_KENYA.md`).
- Launch scope: **optional**. Many small ISPs will not create API operators. Collections (STK + C2B) work without them.

## 8. Pull Transactions (reconciliation for missed C2B)

- Register once: `{"ShortCode","RequestType":"Pull","NominatedNumber":"2547…","CallBackURL"}`. The nominated number is the Safaricom MSISDN on the shortcode's KYC record. The shortcode must already be live with C2B registered. Response `1000` means registered; `1001` means already registered.
- Query: `{"ShortCode","StartDate":"YYYY-MM-DD HH:MM:SS","EndDate":…,"OffSetValue":"0"}` returns `transactionId, trxDate, msisdn, transactiontype (e.g. c2b-pay-bill-debit), billreference, amount, organizationname`. **48-hour retention.** Run it hourly for the last 3 h and daily for the last 48 h.
- It may need enabling via `apisupport@safaricom.co.ke`. Treat it as a "nice to have".
- **Ultimate fallback:** the ISP downloads the statement (CSV/XLS) from the M-Pesa Org portal and uploads it to NetPort for matching. Build this importer at launch. It also covers ISPs whose shortcode is not yet Daraja-linked.

## 9. Go-live process (per ISP shortcode)

**Prerequisites the ISP owns:**
1. A live Paybill or Till (Store/HO number for tills). Apply via `M-PESABusiness@Safaricom.co.ke`.
2. A **Business Administrator** on `org.ke.m-pesa.com`. Safaricom's onboarding team creates the first one; for tills, settlement must be set to bank before an admin is created.
3. That admin's (or a Business Manager's) **username and Safaricom phone**, which receives the OTP.

**Steps (Daraja 3.0, about 15 min plus up to 24 working hours):**
1. Portal → **Go Live**. Set Verification Type to Short Code. Enter the shortcode (Paybill, or Store/HO), the Organization Name (exactly as registered, no symbols), and the M-Pesa username (case-sensitive).
2. An OTP is sent by SMS to that operator's phone (5-min validity). The ISP reads it out or types it in.
3. Select products: **Lipa Na M-Pesa (STK) + C2B**. Do not tick B2C (C2B and B2C cannot share an app).
4. Approval comes within about 24 working hours (Mon–Fri 08:00–17:00). The production Consumer Key/Secret appear in My Apps. **The Passkey is emailed / shown on the app card.**

There are no longer test-case uploads; go-live is self-service. **Only one live app per shortcode**: if one already exists ("An app with the shortcode provided already exists"), reuse that app's keys. Commercial APIs (Ratiba, B2B Express) need a signed agreement.

### 9.1 How SaaS billing providers onboard shortcodes (options)

| Model | How it works | Used by | Fit for NetPort |
| --- | --- | --- | --- |
| **A. ISP-owned app, ISP pastes keys** | ISP (or NetPort on a call) does Go Live in the **ISP's own Daraja account**, then pastes Consumer Key, Secret, Passkey (+ optional initiator) into NetPort. NetPort validates instantly | Lipana, VePay "BYO paybill", Kodisawa, most Kenyan ISP billers | **Recommended default.** Cleanest ownership story for the CBK perimeter and KDPA |
| B. NetPort-held app | NetPort's Daraja account submits Go Live using the ISP's admin username; the ISP enters the OTP; keys live in NetPort's account | Some agencies | Faster onboarding, but NetPort "controls" the ISP's payment app. Avoid, or document it in the contract |
| C. Aggregator / shared paybill | Payments go to the provider's paybill, then settle to the merchant | VePay shared mode, Pawa (+5%) | **Rejected by owner decision** (pooling of funds → PSP licence) |

Store credentials **AES-256-GCM encrypted** with the tenant id as associated data (AAD), so ciphertext cannot be replayed across tenants. Never put them in job payloads or logs. Validate them by fetching a token during onboarding.

## 10. Tariffs and their implications (Nov 2026)

**Paybill standard tariff** (the ISP picks one at paybill setup; the total per band is the same, only who pays changes):

| Amount (KES) | Total fee | Mgao (cust / biz) |
| --- | --- | --- |
| 1–100 | 0 | 0 / 0 |
| 101–500 | 5 | 5 / 0 |
| 501–1,000 | 10 | 10 / 0 |
| 1,001–1,500 | 15 | 10 / 5 |
| 1,501–2,500 | 20 | 13 / 7 |
| 2,501–3,500 | 25 | 16 / 9 |
| 3,501–5,000 | 34 | 16 / 18 |
| 45,001+ | 108 (cap) | 24 / 84 |

- *Business Bouquet*: the customer pays all. *Customer Bouquet*: the business pays all. *Mgao*: split.

**Till (Buy Goods)**: free for the customer. Since Aug 2026 the merchant pays **0 for ≤KES 500**, **0.55% for 501–36,363**, and a **KES 200 cap** above that.

**Implications:**
- A typical KES 1,500–3,000 home plan costs KES 15–25 per payment on Paybill, versus KES 8–17 merchant-side on a Till. Tills are cheaper, but they lose the account reference.
- Show subscribers "fees may apply" copy for Business Bouquet paybills. NetPort must **not** add surcharges, since it does not touch funds.
- Daraja itself is free; you pay M-Pesa tariffs only.
- Ratiba (standing orders) costs 5% capped at KES 5 per execution and needs a commercial agreement. It is a later "auto-pay" feature.

## 11. Idempotency & reconciliation checklist

- [ ] `payment_intents` table: unique `(tenant_id, checkout_request_id)`. Created **before** the STK response returns to the client.
- [ ] `payments` table: unique `(tenant_id, mpesa_receipt)`. Every path (STK callback, C2B confirm, STK Query, Pull, statement import, manual entry) upserts on the receipt.
- [ ] Callback handler: verify path secret → (log/enforce IP) → persist raw event to `payment_events` (append-only, PII-minimised) → enqueue `critical-payments` job → return 200. Target under 200 ms.
- [ ] Allocation job is idempotent. It allocates to invoices oldest-first, puts any surplus into **account credit**, then emits `service.restore` only when the balance is cleared or the plan is renewed (partial payment does not reconnect unless tenant policy allows).
- [ ] One open STK per phone per tenant (Redis lock, 120 s TTL), to avoid `1001`.
- [ ] Pending sweeper: STK Query at 45 s / 2 m / 5 m / 15 m. Mark `unknown` after 15 m (not `failed`). Final resolution comes from C2B/Pull/statement.
- [ ] Never auto-refund or re-prompt on `1037`/no-callback without a query.
- [ ] Hourly Pull Transactions (if enabled) for the last 3 h; daily statement import diff. Three outcomes: **on statement but not in DB** → ingest; **amount mismatch** → alert; **in DB but not on statement** → alert as possible forged callback, never auto-fix.
- [ ] Suspense queue UI for unmatched/till payments, with staff approve/assign and audit log.
- [ ] Per-tenant OAuth token: Redis key `daraja:token:{tenantId}`, `SET NX` mint lock, TTL `expires_in - 300`. Refresh-once on "Invalid Access Token".
- [ ] Per-tenant rate limit on outbound Daraja calls, plus a circuit breaker on `500.003.0x`.
- [ ] Alert if a tenant receives **zero** C2B confirmations for N hours during business hours. This usually means the URLs were deleted/overwritten by another system.

## 12. "Instructions + manual approval" fallback (before the shortcode is Daraja-linked)

- Show "Pay to Paybill **X**, Account **A10234**" (or Till **Y**, then send the M-Pesa message/code).
- The subscriber submits the M-Pesa code (e.g. `TKN7RT61SV`) in the portal. The pending payment goes to the staff queue, and staff approve against the ISP's M-Pesa SMS or the Org portal.
- Validate the code format `^[A-Z0-9]{10}$`, and enforce uniqueness per tenant to prevent reusing one code twice.
- Statement upload later auto-confirms the pending manual claims.

## Sources

- Safaricom Daraja API catalogue: https://developer.safaricom.co.ke/apis ; Getting Started (IPs, certs): https://developer.safaricom.co.ke/apis/GettingStarted ; Pull Transaction: https://developer.safaricom.co.ke/apis/PullTransaction
- Daraja reference rendering (C2B, STK, Pull): https://daraja.lumierelabs.xyz/docs/daraja/payments/c2b , https://daraja.lumierelabs.xyz/docs/daraja/payments/mpesa-express , https://daraja.lumierelabs.xyz/docs/daraja/account/pull-transactions
- codeAmani Daraja guide (reviewed 2026-10-20: tokens, result codes, masking, URL rules): https://tech-stack.codeamanilabs.org/guide/daraja-api
- Kimcard production guide (till pairing / 2028, reconciliation): https://kimcardtechnologies.com/blog/mpesa-daraja-integration-guide
- KenZobe API keys guide (till Store/HO number): https://www.kenzobe.com/blog/mpesa-daraja-api-keys
- MSISDN masking (Mar 2026): https://techtrendske.co.ke/2026/03/23/m-pesa-number-masking-rollout-this-week/ ; Centipid ISP M-Pesa guide: https://centipidbilling.com/blog/how-to-integrate-mpesa-with-a-billing-system
- Register URL errors: https://tailoredhosting.co.ke/guides/mpesa-c2b-register-url-errors
- Go Live: https://dev.to/msnmongare/how-to-go-live-on-the-m-pesa-daraja-api-1iip , https://laraveldaraja.com/guides/going-live/ , https://kodisawa.co.ke/help/connect-mpesa-daraja-keys
- Multi-tenant patterns: https://laraveldaraja.com/tutorials/multi-tenant/ , https://www.lipana.dev/docs , https://pay.ve.ke/
- Pull Transactions: https://github.com/Ghostscypher/php-mpesa/blob/main/mpesa_endpoints.md , https://laraveldaraja.com/apis/pull-transactions/
- Tariffs: https://www.safaricom.co.ke/images/Downloads/paybill-standard-tariff.pdf , https://www.safaricom.co.ke/personal/voice/pata-more/pata-more-na-pochi-la-biashara
