# Kenya Compliance — Research for NetPort

_Last researched: 23 Nov 2026. This is engineering/product research, not legal advice. Get a Kenyan advocate's written opinion on items marked ⚖️ before scaling past pilots._

## 0. TL;DR

1. Under KDPA 2019, NetPort is a **data processor** for ISP subscriber data (the ISPs are controllers), and a **controller** for its own ISP-customer, staff, and marketing data. The **processor must notify the ISP of a breach within 48 h**; the ISP must notify ODPC within 72 h.
2. **ODPC registration**: ISPs are "telecommunications network or service providers" and **must register regardless of size**. NetPort must register as a processor once turnover reaches KES 5M **or** it has 10+ staff. **Recommend registering now** (KES 4,000; valid 2 years). Pilot ISPs' due diligence will ask for it.
3. **Hosting outside Kenya (Render Frankfurt, Vercel global) is a cross-border transfer.** It is allowed with documented "appropriate safeguards" (s.48 + Reg 40–41). There is **no localisation mandate** for ISP billing data (not a "strategic interest" category), but keep a transfer record.
4. ⚖️ **"We don't hold funds" is necessary but not sufficient for the CBK perimeter.** The NPS Act's PSP definition explicitly covers "any other person… that **processes or stores data on behalf of** such payment service providers **or users of such payment services**", and the High Court (KENEX v CBK, 2022) read it widely. Design and contract so the ISP is clearly the merchant and controls the payment relationship, and get a legal opinion.
5. **eTIMS applies to every ISP sale** (all businesses, VAT-registered or not, since 1 Sep 2023). NetPort receipts are **not** tax invoices. Integrate later via a KRA-certified integrator; NetPort itself must issue eTIMS invoices to ISPs for its subscription fees.
6. **Excise duty on internet data services is 15%** (cut from 20% by Finance Act 2023), plus 16% VAT on the excise-inclusive value. Separately billed installation/equipment is not excisable (Mawingu TAT ruling, 2024).
7. **SMS sender IDs**: Africa's Talking lists KES 8,700 (Safaricom only) / KES 14,100 (Safaricom + Airtel). Safaricom takes **2 working days** (raised Mon/Thu before 12:30); Airtel takes 5 working days. Separate promotional vs transactional IDs.
8. **ISPs need a CA licence** (often CNSP, NFP-T3, or ASP). NetPort, as pure SaaS, likely needs none ⚖️. Capture the ISP's licence number at onboarding.

## 1. Kenya Data Protection Act 2019 (KDPA)

### 1.1 Roles

| Data | NetPort role | Controller |
| --- | --- | --- |
| Subscriber profiles, phones, payments, tickets, usage, router/CPE data | **Processor** | The ISP (tenant) |
| ISP owner/staff accounts, NetPort billing of ISPs, product analytics, NetPort marketing | **Controller** | NetPort |

Reg 4(4) (Registration Regs): a processor that processes "other than as instructed" **becomes a controller** for that activity. Do **not** use subscriber data for NetPort marketing, cross-tenant analytics, or model training without a contractual basis.

### 1.2 ODPC registration (Registration Regulations 2021)

- Mandatory unless **both** turnover < KES 5M **and** fewer than 10 employees. The exemption does **not** apply to Third Schedule purposes, which include **"telecommunications network or service providers"** (i.e. every ISP tenant) and "provision of financial services".
- Fees (Second Schedule):

| Category | Registration | Renewal |
| --- | --- | --- |
| Micro/small (≤50 staff, ≤KES 5M) | KES 4,000 | KES 2,000 |
| Medium (51–99 staff, KES 5M–50M) | KES 16,000 | KES 9,000 |
| Large | KES 40,000 | per Schedule |

  Certificates are valid **2 years**. Apply online (Form DPR1) at odpc.go.ke. A controller that also processes registers for both roles and pays both fees.
- **Recommendation:** register NetPort as a **processor** (and controller for its own data) before the first paid pilot. Make "ISP ODPC registration number" an onboarding field, and nudge unregistered ISPs, because they are non-exempt.

### 1.3 Data Processing Agreement (DPA) with each ISP

KDPA s.42 and the General Regs require a written contract. The DPA should cover:

- Subject matter, duration, nature/purpose, data categories (identity, contact, location/address, payment, usage, device), and data subjects (subscribers, ISP staff).
- Processing **only on documented instructions**, with confidentiality of personnel.
- Security measures (encryption at rest/in transit, RBAC, audit logs, backups, pen-testing cadence).
- **Sub-processors list**, with notice of changes: Render (US/EU), Vercel, Africa's Talking, Meta/WhatsApp, Safaricom (independent controller for M-Pesa), eTIMS integrator, email provider, error tracker.
- **Breach notice to the ISP without delay and within 48 h** (s.43(3)), with the details listed in s.43(5).
- Assistance with data-subject rights (access, rectification, erasure, objection) and with DPIAs.
- Deletion or return of data at termination (e.g. export within 30 days, then delete; backups expire per their own retention).
- Cross-border transfer terms (see 1.5) and audit rights.

### 1.4 Breach handling

- Controller (ISP) → ODPC within **72 h** of awareness where there is real risk of harm (s.43(1)); communicate to data subjects unless encryption mitigates (s.43(6)). Keep a breach register (s.43(8)).
- **Engineering implications:** centralised security-event logging with tenant tagging; a runbook that lets NetPort tell **which tenants** are affected within hours; a per-tenant incident contact; and template notifications. For NetPort's own controller data (ISP staff accounts), NetPort notifies ODPC itself.

### 1.5 Cross-border transfer & residency

- s.48 allows transfer with proof of appropriate safeguards, jurisdictions with commensurate law, or necessity (e.g. performance of contract). General Regs 40–41: **document** each transfer basis (date/time, recipient, justification, data description) and provide it to ODPC on request. ODPC published a **Cross-Border Data Transfer Guidance Note (Apr 2026)**.
- **Localisation (s.50 + Reg 26)** applies only to strategic-interest processing: civil registration, elections, public finance, protected computer systems/Critical Information Infrastructure, basic education, and primary/secondary healthcare. **ISP billing/CRM is not listed**, so hosting in Frankfurt (EU: GDPR = commensurate law) is permissible with documentation.
- **Actions:** pick EU regions (Render `frankfurt`), sign Render's and Vercel's DPAs (both offer GDPR DPAs), keep a **transfer register** in `docs/` or the admin console, and disclose hosting locations in the ISP DPA. A large ISP flagged as CII could later require a Kenyan serving copy. The dedicated-deployment option in ARCHITECTURE.md covers that.

### 1.6 Other KDPA must-dos

- A privacy notice template for ISPs to show subscribers (NetPort-hosted portal footer), with consent for marketing SMS/WhatsApp **separate** from service messages.
- Data minimisation: M-Pesa names/phones are personal data. Since Safaricom now masks MSISDN, store only what you need, and redact payloads in logs.
- Retention: payments/invoices are kept **5+ years** for tax (KRA). Delete tickets/usage per ISP policy. Inactive-subscriber purge settings belong to the ISP.
- DPIA (s.31) for high-risk processing. Location/usage profiling at scale qualifies, so produce one DPIA for the platform that ISPs can reuse.
- Appoint a Data Protection Officer contact (can be part-time) and publish it.

## 2. CBK / National Payment System Act — proving NetPort is not a PSP ⚖️

**The law:** NPS Act s.2 defines a "payment service provider" to include (i) anyone providing services relating to sending/receiving/storing/processing of payments through an electronic system, and **(iii) "any other person… that processes or stores data on behalf of such payment service providers or users of such payment services"**. s.12 prohibits operating as a PSP without CBK authorisation (fine up to KES 500,000 and/or 3 years). In *KENEX v CBK* (2022) the High Court upheld a wide reading for a software provider.

**Market reality:** Kenyan ISP billing SaaS (Centipid, Bitwave, Lipana-style BYO-paybill tools, and others) operate by calling Daraja with the **merchant's own credentials**, with settlement direct to the merchant. Pawa and shared-paybill aggregators are the ones clearly in PSP territory.

**Design controls that strengthen the technology-supplier position** (most are already owner decisions):
1. Funds **settle directly** to the ISP's own Paybill/Till/bank. NetPort never has a settlement account, float, escrow, or B2C payout capability for tenant money.
2. **The ISP owns the Daraja app** (go-live in the ISP's own Daraja account; ISP-held keys). NetPort stores the keys encrypted as the ISP's agent, and the ISP can revoke them at any time.
3. **The customer relationship is ISP ↔ subscriber.** The STK prompt shows the ISP's business name; receipts are in the ISP's name; NetPort branding is "powered by".
4. **No stored value.** "Account credit" is a prepayment ledger **of the ISP's** service (an advance payment held by the ISP), not a wallet. Do not call it "NetPort Wallet", do not allow P2P transfers, cash-out, or use across ISPs.
5. **No unilateral money movement.** Reversals/refunds are initiated by ISP staff (or done on the M-Pesa Org portal), never automatically by NetPort.
6. **Contracts:** the MSA states NetPort is a software provider; the ISP is the merchant of record and responsible for payment terms, refunds, and disputes.
7. **NetPort's own revenue** (fees from ISPs) is ordinary merchant collection on NetPort's own paybill. That is fine.

**Action:** obtain a short written opinion from a Kenyan fintech advocate on items 1–6 before scale, and before adding anything like card acquiring, B2C payouts, or shared paybills.

## 3. KRA: eTIMS, VAT, excise

- **eTIMS**: from **1 Sep 2023** (Finance Act 2023) **all persons in business**, including non-VAT-registered ones, must issue invoices via eTIMS. From **1 Jan 2024**, expenses without eTIMS invoices are **not tax-deductible** for the buyer. This matters most to B2B subscribers (corporate clients of ISPs).
- **Integration routes**: OSCU (always-online system-to-system), VSCU (bulk/offline), the eTIMS web portal, eTIMS Client, or USSD `*222#` for tiny traders.
- **Becoming a certified third-party integrator** requires CR12, a business permit, director IDs, a TCC, **three qualified technical staff (CVs + contracts)**, a notarised solvency declaration, architecture docs, and the integration software **on a read-only optical disk**. Interim then final certification. **Too heavy for launch.**
- **Recommendation:** Phase 1, NetPort issues receipts marked "Payment receipt — not a tax invoice" and exports sales for the ISP's own eTIMS. Phase 2, integrate a **certified integrator's API** (e.g. Risiti Platform API for multi-merchant platforms; ProTax REST `POST /invoice` returning `cu_invoice_no` + QR), with per-ISP eTIMS credentials. Store the KRA fiscal number and QR on each invoice.
- **Tax config per tenant**: `vatRegistered` (VAT 16%; registration mandatory above KES 5M turnover), `exciseApplicable` (**15%** on internet data services' excisable value; VAT is charged on the excise-inclusive value), and a split between service and infrastructure/installation lines (not excisable). The ISP's accountant decides; NetPort just computes and prints the breakdown.
- **NetPort itself** must issue eTIMS invoices for its subscription fees to ISPs, and register for VAT at KES 5M turnover. Its SaaS fees are VATable electronic services.

## 4. SMS sender IDs & messaging rules

| Item | Africa's Talking (Kenya) |
| --- | --- |
| Sender ID setup | **KES 8,700** Safaricom only; **KES 14,100** Safaricom + Airtel bundle; KES 8,700 Airtel; KES 4,500 Telkom; KES 9,000 Equitel. AT's page also says "currently free to raise Sender IDs", so **confirm before budgeting** |
| Lead time | Safaricom **2 working days** (submitted before 12:30 on **Mon/Thu**); Airtel 5 working days; Telkom 2; Equitel 7–14 |
| Docs | Company registration cert, KRA PIN, authorisation letter on letterhead, use-case description |
| Price per SMS | Safaricom KES 0.80 (spend <20k/mo) → 0.70 → 0.60 → 0.40 (>400k/mo). 160 GSM chars; 70 with Unicode/emoji |

Rules and recommendations:
- Safaricom typically requires **separate transactional vs promotional** sender IDs. Promotional messages need opt-out and should be sent only **07:00–19:00**. OTPs and receipts go on transactional IDs.
- **Default:** one NetPort-owned transactional sender ID (e.g. `NETPORT` or a neutral brand) for OTP/receipts across tenants, plus an optional ISP-branded sender ID (registered in the ISP's name; the ISP pays the setup fee, or brings its own AT account). Start the Safaricom + Airtel registration **now**, since it is on the critical path for SMS-OTP login.
- Keep messages GSM-7 (no emoji) to stay at 160 chars per part.
- WhatsApp (Meta Cloud API) needs Meta Business verification + approved templates. Utility/auth templates cost USD 0.004 per delivered message in Kenya.

## 5. Communications Authority (CA) considerations

**ISPs (tenants) must be licensed** under the Kenya Information and Communications Act. Relevant 2026 categories:

| Licence | Scope | Fees |
| --- | --- | --- |
| **Community Network Service Provider (CNSP)** | Geographically bounded community (≤ an administrative sub-location); licence-exempt/light bands | App KES 1,000; initial KES 5,000; 10-yr term |
| **Network Facilities Provider Tier 3 (NFP-T3)** | Own infrastructure in up to **3 counties** | App KES 5,000; initial KES 200,000; annual **max(0.4% of gross revenue, KES 160,000)**; 15 yrs |
| **Applications Service Provider (ASP)** | Retail services over a licensed NFP's infrastructure (typical for resellers/small ISPs) | App KES 5,000; initial KES 100,000 (15 yrs) or 300,000 (25 yrs); annual **max(0.4%, KES 80,000)** |

Also relevant: **type approval** of radio equipment, spectrum fees for licensed bands, and the **Consumer Protection Regulations** (clear tariffs, notice of changes, complaint handling). NetPort's ticketing and notice features help ISPs comply.

**NetPort**: as a SaaS that does not operate networks or convey signals, it likely needs **no CA licence** ⚖️. Reselling SMS is done via licensed aggregators (AT).

**Onboarding fields**: ISP CA licence category + number + expiry (displayed on the subscriber portal footer). Warn on expiry, but **do not block** service.

## 6. Compliance backlog for build agents

1. Tenant onboarding fields: KRA PIN, CA licence (type/number/expiry), ODPC registration number, VAT/excise flags, DPO contact.
2. Click-through MSA + DPA acceptance with version tracking (store who/when/version).
3. Sub-processor list page, transfer register, and breach runbook in `docs/`.
4. PII-redacting logger; encrypted secrets (Daraja keys, router creds) with key rotation.
5. Receipt template labelled "not a tax invoice" until eTIMS is on; invoice model with `fiscalNumber`, `fiscalQr`.
6. Marketing-consent flag per subscriber, separate from service notifications.
7. Data export (per subscriber and per tenant) and a deletion workflow.

## Sources

- KDPA 2019 (s.42, 43, 48–50): https://new.kenyalaw.org/akn/ke/act/2019/24/eng%402022-12-31
- Data Protection (Registration) Regulations 2021: https://www.odpc.go.ke/wp-content/uploads/2024/03/THE-DATA-PROTECTION-REGISTRATION-OF-DATA-CONTROLLERS-AND-DATA-PROCESSORS-REGULATIONS-2021.pdf
- ODPC FAQs (thresholds, fees, exempt sectors): https://odpc.go.ke/faqs/ ; ODPC registration guidance note (renewal fees, 2-year validity): https://www.odpc.go.ke/wp-content/uploads/2024/02/ODPC-Guidance-Note-on-Registration-of-Data-Controllers-and-Data-Processors.pdf
- Data Protection (General) Regulations 2021 (Reg 26, 40–41): https://www.odpc.go.ke/wp-content/uploads/2024/03/THE-DATA-PROTECTION-GENERAL-REGULATIONS-2021-1.pdf
- ODPC Cross-border Transfer Guidance Note (Apr 2026): https://www.odpc.go.ke/wp-content/uploads/2026/04/Guidance-Note-on-Cross-border-Data-Transfers.pdf
- NPS Act (PSP definition, s.12): https://new.kenyalaw.org/akn/ke/act/2011/39/eng@2025-11-04 ; KENEX v CBK: https://bowmanslaw.com/insights/kenya-the-high-court-upholds-wide-interpretation-of-payment-service-providers/ ; PSP perimeter analysis: https://snnyagaadvocates.co.ke/insights/fintech-psp-licence-kenya
- KRA eTIMS FAQs: https://www.kra.go.ke/helping-tax-payers/faqs/learn-about-etims ; non-VAT onboarding notice: https://www.kra.go.ke/news-center/public-notices/2071-on-boarding-of-non-vat-taxpayers-on-etims ; system-to-system/certification: https://www.kra.go.ke/business/etims-electronic-tax-invoice-management-system/learn-about-etims/etims-system-to-system-integration , https://etims.kra.go.ke/main/signup/indexLearnMore
- Excise 15% on internet data: https://taxsummaries.pwc.com/kenya/corporate/other-taxes , https://new.kenyalaw.org/akn/ke/act/2015/23/eng@2024-12-27 ; infrastructure not excisable (Mawingu TAT): https://hisibati-consulting.co.ke/excise-duty-on-internet-data/
- Africa's Talking SMS/sender ID pricing: https://africastalking.com/sms/bulksms ; timelines: https://community.africastalking.com/forum/help-18238/topic/at-help-comprehensive-94/ ; sender ID practice: https://mobiwave.co.ke/guides/sender-id-registration-kenya
- CA licence terms 2026: NFP-T3 http://www.ca.go.ke/sites/default/files/2026-07/NETWORK%20FACILITIES%20PROVIDER%20-%20TIER%203%20%28NFP-T3%29.pdf ; ASP https://www.ca.go.ke/sites/default/files/2026-07/APPLICATIONS%20SERVICE%20PROVIDER%20%28ASP%29.pdf ; CNSP https://www.ca.go.ke/sites/default/files/2026-07/COMMUNITY%20NETWORK%20SERVICE%20PROVIDER%20%28CNSP%29.pdf ; market structure http://www.ca.go.ke/sites/default/files/2026-05/Telecommunications%20Market%20Structure.pdf
