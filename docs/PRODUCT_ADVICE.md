# Product advice — plain answers for NetPort

_Advisory for founders and pilot conversations. 23 Nov 2026. Not a marketing page._

Related research: `docs/research/DECISIONS.md`, `ISP_FEATURES.md`, `ROUTER_CONTROL.md`, `HOSTING_PILOT_KE.md`, `docs/RUNBOOK.md`.

---

## Local test credentials (from RUNBOOK)

Canonical copy: [`docs/RUNBOOK.md`](RUNBOOK.md). Quick reference:

| Who | How |
| --- | --- |
| **Platform owner** | `owner@netport.local` / `ChangeMe123!` at `/auth/platform` (bootstrap with `NETPORT_OWNER_PASSWORD`) |
| **ISP staff (smoke)** | Slug `smoke-isp-1123` · `owner@smoke-isp-1123.local` / `ChangeMe123!` at `/auth/staff` |
| **Subscriber** | Phone `0711223344` · OTP from **DevSMS** when `SMS_PROVIDER=console` — tenant from host (local: `?tenant=smoke-isp-1123` for engineers only; subscribers never type a slug) |

URLs: app `http://localhost:8080` · API health `http://localhost:3000/health`.

---

## 1. What subscribers see

Subscribers land on the **ISP’s branded portal**, not NetPort marketing.

- Typical hosts: `https://<isp-slug>.netport.co.ke` or the ISP’s own `https://portal.theirbrand.co.ke` (CNAME → NetPort).
- Logo, colours, Paybill/Till, WhatsApp number, and support copy come from **tenant settings**.
- Login is **phone/email + SMS OTP only** — the tenant is already known from the subdomain or custom domain. Subscribers never enter a workspace slug.
- Pay, tickets, Wi-Fi change, and receipts feel like “my ISP’s app.”
- NetPort’s own site (`netport.co.ke`) is for **ISP owners** (sales + platform ops). Subscribers should rarely see it.

**Talking point:** “Your customers never have to know the software brand — they see your name and pay your Paybill.”

---

## 2. Why we don’t ask for “ISP name” at login

**White-label model**

| Actor | Tenant how? | Credentials |
| --- | --- | --- |
| **Subscriber** | Subdomain or custom domain (host resolution) | Phone/email + OTP only — no slug field |
| **ISP staff** | May type workspace **slug** on `/auth/staff` | Slug + email + password |
| **Platform owner** | N/A (platform surface) | Email + password on `/auth/platform` |

Asking subscribers (or staff) for a free-text “ISP name” fails in practice:

- Names are ambiguous (“QuickNet”, “Quick Net Homabay”, trading name vs CA licence name).
- Typos create support tickets; two people from the same ISP type different strings.
- The **slug** (and custom domain) is the stable tenant key already stored in the database — subscribers inherit it from the URL; staff use the short workspace ID on `/auth/staff`.

**Talking point:** “Customers open your portal link and sign in with their phone. Staff get a short workspace ID (and optionally your own domain). That’s how we keep accounts from mixing.”

---

## 3. SMS vs WhatsApp; platform gateway vs BYO

| Channel | Role in Kenya | Cost signal (2026) |
| --- | --- | --- |
| **SMS** | OTP login, expiry reminders, pay links when WhatsApp isn’t set up | Africa’s Talking Safaricom basic ≈ **KES 0.80**/SMS **per segment** (~160 GSM chars); sender ID setup (Safaricom+Airtel bundle) **KES 14,100** ([AT Bulk SMS](https://africastalking.com/sms/bulksms)) |
| **WhatsApp** | Receipts, reminders, support chat; OTP later | Utility/auth templates often **≈ USD 0.004–0.008**/msg via Meta/BSP; AT lists setup **USD 85** + **USD 50**/mo ([AT WhatsApp](https://africastalking.com/chat/whatsapp)) |

**Pilot recommendation**

1. **Platform Africa’s Talking only** for day-to-day SMS (OTP + critical notices). Charge ISPs **per segment** with markup (AT + 20–30% or ~KES 1.00–1.20). BYO AT stays in **Advanced** (collapsed) — not the main Settings path.
2. **WhatsApp = deep link (`wa.me`) to the ISP’s business number** for human support in the pilot — no Meta Business API required on day one.
3. Add **WhatsApp utility templates** (P1) once Meta verification is done; keep SMS as fallback for OTP and non-WhatsApp users.

**BYO later:** Large ISPs with their own AT key can use Advanced; prefer platform simplicity for the pilot.

---

## 4. Conditional offers — feasible?

**Yes, for the pilot’s definition of “conditional.”**

Already modelled in product:

- **Vouchers** with plan eligibility, max redemptions, per-user limits, and segments (`active` / `suspended` / `expiring`) — see `voucher-rules` / campaigns APIs.
- **Campaigns** shown in the subscriber portal with impression/click tracking.
- **Referrals** with discount / free days / credit / voucher rewards.

What “conditional” should mean in sales talk:

- “10% off if you renew before expiry,” “full month free for suspended who return,” “voucher only on Plan X,” “first 50 redemptions.”

What to **not** promise yet without more build:

- Real-time offers driven by **live radio SNR / tower load**.
- Complex multi-step promotions that need eTIMS fiscal rules mid-flight.

---

## 5. Router Wi-Fi password — how it works

Plain story:

1. Subscriber (or staff) submits a new password in the portal (8–63 printable ASCII).
2. NetPort queues a job (`set_wifi_password`).
3. The **worker** calls a small **VPN relay** (`VPN_RELAY_URL`) on a hub VPS — not the public internet into the CPE.
4. The hub reaches the device over the ISP’s tunnel:
   - **MikroTik CPE** — RouterOS REST (`/interface/wifi` or legacy `wireless`).
   - **ONT / other CPE** — **TR-069** via GenieACS on the hub (task may wait until the next inform → status “pending”).
5. UI shows honest states: queued → running / queued at device → applied / failed / skipped.

**Talking point:** “We never ask customers to open Winbox. The router dials into a private tunnel; we push the change and only say success when the device confirms.”

Details: `docs/ROUTERS.md`, `docs/research/ROUTER_CONTROL.md`.

---

## 6. Downtime detection — recommendation

**Do not** use cloud speedtests (Ookla from Frankfurt, etc.) as the source of truth for “the ISP is down.” Those measure the path to a foreign probe, not the customer’s last mile.

**Recommend for Phase 2 (after billing + reconnect are trusted):**

1. **NAS health** — WireGuard/L2TP handshake age, MikroTik `/system/resource`, “last seen.”
2. **MikroTik Netwatch / scripting** on the ISP core (or NetPort polling of critical hosts) for upstream and key towers.
3. Staff-declared outages with **bulk SMS/WhatsApp** to the affected site’s subscribers.
4. Optional later: CPE TR-069 last-inform gaps.

Pilot Phase 1 can show **router online/offline** from the VPN hub and let staff broadcast; automated “tower X down → notify 400 homes” is Phase 2.

---

## 7. Will ISPs pay? Differentiation vs Splynx

**Yes, if** you hit parity on M-Pesa auto-reconnect + MikroTik suspend, and sell **care** (portal, tickets, Wi-Fi self-serve, outage honesty) harder than another KES 25 billing clone.

| | **Local KE tools** (Bitwave, Centipid, CleverNetworks, …) | **Splynx** | **NetPort** |
| --- | --- | --- | --- |
| Price floor | ~**KES 25**/PPPoE user + ~3% hotspot; min often KES 500 | Entry **USD 255/mo** (≤400 active) + bands ([Splynx pricing](https://splynx.com/pricing/)) | Match local: **KES 25** (+ milder hotspot %) — see `ISP_FEATURES.md` |
| M-Pesa | Native / expected | Add-on / integration | First-class Daraja; **funds stay on ISP Paybill** |
| Network | MikroTik API / RADIUS | Full RADIUS + ACS + IPAM + field apps | API-first MikroTik + VPN hub; RADIUS/ACS later |
| Sweet spot | Small–mid Kenyan WISPs | Larger / multi-country / RADIUS-heavy | Kenyan WISPs who want **customer care SaaS**, not a full NMS replacement |

Splynx wins on **breadth** (RADIUS, ACS at scale, inventory, tech apps). NetPort should **not** claim to replace Splynx for a 5,000-sub RADIUS shop on day one. NetPort wins when the ISP says: “I need M-Pesa that just works, a portal my customers trust, and I will not pay USD 255 minimum.”

Pilots: **90 days free up to ~500 subs** in exchange for feedback + case study (per `DECISIONS.md` / `ISP_FEATURES.md`).

---

## 8. Skills to take this to ISPs

You (or a partner) need enough of these to close and onboard:

| Skill | Why |
| --- | --- |
| **MikroTik PPPoE / hotspot** (profiles, secrets, walled garden) | Paste onboarding script; import `/ppp/secret`; debug suspend |
| **M-Pesa Daraja + Org portal** (STK, C2B URLs, statement CSV) | Go-live call; cut-over from old biller |
| **Basic WireGuard / VPN** | Hub ↔ NAS tunnel |
| **Kenyan WISP sales language** | Areas, towers, “reconnect in 30s,” Paybill vs Till |
| **Support process** | Tickets, quiet hours, report-only suspension first month |
| **Light compliance talk** | ODPC/DPA one-pager; “we never hold subscriber money” |

Nice-to-have later: GenieACS/TR-069, RADIUS, eTIMS integrator.

---

## 8b. Database: shared Postgres only (no “bring your own DB”)

**Pilot policy: do not offer “connect your own database.”**

- All ISP tenant data lives in **NetPort’s shared Postgres** with `tenant_id` + **RLS**.
- A customer-owned Postgres would mean schema drift, migration hell, broken RLS assumptions, and a support surface we cannot staff in pilot.
- Exports / imports: use the **standard CSV template** (`public/templates/customers-import.csv` — headers `phone,name,email,account_number,plan`). Unknown columns are rejected with a clear error. Statement CSV import for M-Pesa/bank matching remains staff-side.

**Talking point:** “Your data is isolated by design in our multi-tenant database. You can export customers via CSV; we don’t ask you to run Postgres.”

---

## 8c. Bank payments (instructions + staff approve)

Bank is **enabled when the tenant has active bank accounts**. Flow:

1. Subscriber sees **ISP receiving account** details (name, number, reference = subscriber account).
2. They transfer from their own bank / bank paybill — **PIN stays on their bank app**.
3. They submit “I’ve already paid” with a bank reference → **staff approve** or match a statement import.

**Never** ask for bank username/password or card PAN. Card and Airtel Money stay hidden for the pilot. M-Pesa = STK PIN on phone and/or Paybill/Till instructions.

---

## 9. Flat fee vs % of collections

**Bill the ISP a SaaS fee. Never skim the Paybill.**

| Model | Use |
| --- | --- |
| **Per active subscriber (flat-ish)** | Primary: e.g. KES 25 / active PPPoE (tiers as volume grows), **minimum monthly** |
| **% of hotspot revenue NetPort can see** | Secondary, only on tracked voucher/captive STK — **invoice the ISP**, do not intercept settlement |
| **% of all M-Pesa collections** | **Avoid for pilot** — CBK/NPS optics even when invoiced separately; ISPs hate it. See [PRICING_UNIT_ECONOMICS.md](./PRICING_UNIT_ECONOMICS.md) |
| **NetPort’s own Paybill** | Only for **collecting SaaS invoices** from ISP owners (STK to owner) + eTIMS to the ISP |

Subscriber money: **100% to the ISP’s Paybill/Till**. NetPort stores encrypted Daraja credentials and records payments; it does not pool funds (`SECURITY.md`, decision P1/P13). Pilot recommendation: **flat or ~KES 25/active sub**, meter SMS separately.

---

## 10. What’s ready vs not

### Ready enough to pilot (with white-glove)

- Multi-tenant staff console + subscriber portal direction
- M-Pesa STK / C2B path, ledger, statement import, manual claims (Daraja sandbox + production wiring per `MPESA.md`)
- PPPoE/hotspot access commands via queue + MikroTik adapters; VPN relay hook
- Wi-Fi password change (MikroTik + GenieACS adapters)
- SMS provider hook (Africa’s Talking / console)
- Vouchers, campaigns, referrals, tickets (product surface exists)
- Vercel + Render deployment blueprint; RLS tenancy model
- Platform owner bootstrap (`owner@netport.local`)

### Not ready / Phase 2 — be honest in demos

- Production **wildcard custom domains** + Domains API automation (designed; ops still to harden)
- **WhatsApp Business API** templates (links yes; BSP templates later)
- Automated **outage detection** via Netwatch / fleet health (recommend Phase 2)
- Full **RADIUS**, OLT, eTIMS, native mobile apps
- Hardened multi-instance Render / Fly `jnb` latency move
- Self-serve ISP signup without your help on MikroTik + Daraja
- Guaranteed GenieACS for every ONT vendor without ISP ACS cooperation

---

## One-line pitch

**NetPort is Kenya-first ISP care software: subscribers pay your Paybill, get back online fast, and use your branded portal — you pay a clear SaaS invoice, never a cut of collections.**
