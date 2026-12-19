# NetPort founder skills guide

Practical skills to sell, onboard, and support Kenyan estate/building ISPs. Depth beats breadth — learn enough to demo and unblock the first five pilots.

## 1. Sales discovery (talk to ISPs)

- Ask: how many paying subscribers, how they collect today (Paybill / Till / cash), which MikroTik model, who answers WhatsApp at night.
- Map pain: spreadsheet renewals, late suspends, staff theft of cash, no self-service.
- Offer: 14-day trial, Paybill stays theirs, SaaS fee is a separate NetPort invoice (never a skim of M-Pesa).
- Close with a go-live checklist date and one technical owner on their side.

## 2. M-Pesa Daraja (Paybill-first)

- Create a Safaricom Daraja app; understand sandbox vs production.
- Know STK Push vs C2B confirmation URLs; account reference = subscriber account number.
- Comfortable pasting Consumer Key/Secret and Passkey into NetPort tenant settings (encrypted at rest).
- Message clearly: money settles to the **ISP Paybill**; NetPort bills the ISP on a SaaS invoice.

## 3. MikroTik PPPoE / hotspot basics

- Create PPP secrets or hotspot users; enable/disable for suspend/restore demos.
- Profiles for speed tiers; simple queue trees only if the ISP already uses them.
- Winbox navigation enough to verify NetPort API actions after a suspend.

## 4. WireGuard / site VPN

- Stand up a WireGuard peer (VPS or edge) and a MikroTik peer.
- Keep API only on the VPN subnet; no public Winbox/API.
- Diagnose handshake failures (keys, allowed IPs, NAT).

## 5. DNS & custom domains

- CNAME a customer domain to NetPort’s edge hostname; wait for TLS.
- Explain why the NetPort subdomain remains a fallback during cutover.

## 6. Basic Linux

- SSH, `systemctl`, reading logs, copying `.env` safely, restarting the API after config changes.
- Enough Docker/`pm2` to help a hybrid/dedicated tenant if you offer that later.

## 7. Product / compliance talking points

- KDPA: ISP is controller for subscriber data; NetPort is processor — see `docs/research/COMPLIANCE_KENYA.md`.
- CBK: percent-of-collections SaaS fee ≠ holding funds; get counsel before scale.
- Prefer Paybill in decks and demos; Till is fine for single-site shops.

## Learning order (first 30 days)

1. Sales discovery script + one live ISP conversation.
2. Daraja sandbox STK on a test Paybill.
3. One MikroTik lab: PPPoE user suspend/restore by hand, then via NetPort.
4. WireGuard lab to that MikroTik.
5. Walk the in-app docs hub (`/platform/docs`) with a pilot owner.
