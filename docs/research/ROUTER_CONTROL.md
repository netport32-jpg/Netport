# Router & CPE Control — Research for NetPort

_Last researched: 23 Nov 2026._

## 0. TL;DR for builders

1. **Render cannot host the VPN hub.** Render web services expose one HTTP port; private services are reachable only from other Render services; there is no inbound UDP and no documented TUN/NET_ADMIN. Run a **small VPN-hub VPS** (WireGuard + L2TP/IPsec/SSTP for RouterOS v6) with a tiny authenticated **router-gateway** service. The Render worker calls the gateway over HTTPS (mTLS or HMAC).
2. **Disabling a PPPoE secret does not drop the live session.** Always do `disable` (or profile change) **and then** `remove /ppp/active` for that user. The same applies to hotspot (`/ip/hotspot/active remove`).
3. **Prefer "move to an `expired` profile + kick" over hard disable.** The subscriber lands in a walled garden that redirects to the payment page. This is what Kenyan competitors do, and it cuts support calls.
4. **RouterOS v7 REST** (`https://<router>/rest/...`, Basic auth, `www-ssl` service) is the primary transport. **RouterOS v6 has no REST**; use the binary API on **8728 / 8729 (TLS)**.
5. **Wi-Fi passphrase paths differ by stack and vendor.** MikroTik `/interface/wifi` (7.13+, formerly `wifiwave2`) uses `security.passphrase`; legacy `/interface/wireless` uses `security-profiles wpa2-pre-shared-key`. TR-069 CPEs use **one of** `…PreSharedKey.1.KeyPassphrase`, `…WLANConfiguration.{i}.KeyPassphrase`, or TP-Link's `X_TP_PreSharedKey`. **Writing two paths in one SetParameterValues fails atomically** (faults 9002/9003), losing the SSID change too.
6. **Honest status is non-negotiable.** Model router work as *desired state + reconciler*, never "fire and forget".

## 1. MikroTik RouterOS v7 REST API

- Available since 7.1beta4 as a JSON wrapper of the console API. Enable `www-ssl` with a real or self-signed cert (pin the CA in NetPort). `www` (HTTP, 7.9+) is **never** acceptable in production.
- Auth is HTTP Basic with a dedicated user per router, `group` with `read,write,api,rest-api` (+`sensitive` only if reading passphrases), restricted with `address=<hub tunnel IP>/32`.
- Verbs: `GET`=print, `PATCH`=set (records only), `PUT`=add, `DELETE`=remove, `POST /rest/<menu>/<command>`=any command. All values are returned as strings. Requests need `Content-Type: application/json` or you get **415**. Commands time out at **60 s**.
- Errors are HTTP ≥400 with `{"error":406,"message":"Not Acceptable","detail":"…"}`. A `PATCH` without `write` policy returns 400 "missing or invalid resource identifier".

### 1.1 Endpoint cookbook (PPPoE / hotspot)

| Action | Request |
| --- | --- |
| Find a PPPoE secret | `GET /rest/ppp/secret?name=A10234&.proplist=.id,name,profile,disabled` |
| Suspend (preferred) | `PATCH /rest/ppp/secret/*1A {"profile":"np-expired","comment":"np:susp:<jobId>"}` |
| Suspend (hard) | `PATCH /rest/ppp/secret/*1A {"disabled":"true"}` |
| Kick live session | `GET /rest/ppp/active?name=A10234` → `DELETE /rest/ppp/active/*80` (or `POST /rest/ppp/active/remove {".id":"*80"}`) |
| Restore | `PATCH /rest/ppp/secret/*1A {"profile":"<plan-profile>","disabled":"false"}` → kick active so it redials on the right profile |
| Create subscriber | `PUT /rest/ppp/secret {"name":"A10234","password":"…","service":"pppoe","profile":"10M"}` |
| Hotspot user suspend | `PATCH /rest/ip/hotspot/user/*5 {"disabled":"true"}` → `GET /rest/ip/hotspot/active?user=…` → `DELETE /rest/ip/hotspot/active/*N` |
| Hotspot voucher | `PUT /rest/ip/hotspot/user {"name":"V7K2Q","password":"…","profile":"1hr","limit-uptime":"1h"}` |
| Live sessions for usage | `GET /rest/ppp/active?.proplist=name,address,uptime,caller-id` + `/interface` byte counters on `<pppoe-A10234>` |
| Batch set | `POST /rest/ppp/secret/set {".id":"*12,*13","disabled":"true"}` |
| Health | `GET /rest/system/resource` |

Walled-garden setup, done once per router by onboarding script: create a PPP profile `np-expired` with `address-list=np-expired` and a low `rate-limit`, plus firewall/NAT rules that let `np-expired` reach only DNS, the NetPort portal, and Safaricom, and redirect HTTP to the portal. HTTPS cannot be transparently redirected, so expect some subscribers to see "no internet" rather than the redirect. Still SMS them the pay link.

### 1.2 Wi-Fi passphrase on MikroTik CPEs

| Stack | Detect | Change passphrase |
| --- | --- | --- |
| `wifi` package (7.13+; wifi-qcom, wifi-qcom-ac, wifi-mediatek; formerly `wifiwave2`) | `GET /rest/interface/wifi` returns rows | If a named security profile exists: `PATCH /rest/interface/wifi/security/<name> {"passphrase":"…"}`; else inline: `PATCH /rest/interface/wifi/wifi1 {"security.passphrase":"…"}` |
| Legacy `wireless` (all v6, older v7 hardware) | `GET /rest/interface/wireless` returns rows | `PATCH /rest/interface/wireless/security-profiles/<name> {"wpa2-pre-shared-key":"…","wpa-pre-shared-key":"…"}` (v7 REST). On v6: API `/interface/wireless/security-profiles/set` over 8729 |

- WPA2-PSK needs **8–63 printable ASCII** characters. Validate before sending.
- Changing the passphrase disconnects all clients, including the subscriber's own phone. Warn them in the UI.
- Reachability: a subscriber MikroTik behind PPPoE is reachable from the ISP core at its PPPoE address **only** if NetPort's hub has a route into the ISP's subscriber pool via the core tunnel, and the CPE allows API from the hub's tunnel address. Many CPEs are ISP-managed hAPs with this access; customer-owned routers are not reachable. Show "Not manageable" honestly.

### 1.3 RouterOS v6 fallback

- Binary API on TCP 8728 (plain) or 8729 (TLS via `api-ssl`). Node libraries: `node-routeros` / `routeros-client` (verify maintenance before adopting).
- The same menu paths and words apply (`/ppp/secret/set =.id=*1A =disabled=yes`, `/ppp/active/remove`).
- v6 has **no WireGuard**. Use L2TP/IPsec, SSTP, or OpenVPN (v6 OpenVPN is TCP-only).

## 2. Connectivity patterns

| Pattern | Security | Ops effort | Verdict |
| --- | --- | --- | --- |
| **Router dials out to NetPort VPN hub** (WireGuard v7; L2TP/IPsec or SSTP for v6) | API never exposed; per-tenant tunnel keys; hub firewall isolates tenants | One VPS + per-router onboarding script | **Recommended** |
| Router exposes REST/API to internet (public IP or `/ip cloud` DDNS) with an IP allowlist | Large attack surface. MikroTik has a history of mass exploitation (e.g. Winbox CVE-2018-14847); allowlisting Render egress is fragile | Low | **Never** |
| MikroTik Back To Home (`/ip/cloud/back-to-home`, WireGuard relay via MikroTik cloud) | Consumer-oriented; relay is outside our control | Low | Not for fleet automation |
| Userspace WireGuard inside the Render worker (wireguard-go/netstack, e.g. `wireproxy` SOCKS) dialling routers that have **public IPs** | No inbound needed on Render. Requires a public IP on every core router and outbound UDP from Render (unverified) | Medium; per-tenant peers in-process | Spike later; not for pilot |
| Tenant-side agent (small Linux box/container on the ISP LAN polling NetPort over HTTPS) | Outbound-only, no VPN | Hardware per ISP | Good fallback for ISPs that refuse VPN |

### 2.1 Recommended hub design

- **VPS**: 1 vCPU / 1–2 GB, e.g. Hetzner/DigitalOcean Frankfurt (same region as Render; ~USD 5–12/mo), or a Nairobi provider for lower RTT to routers. One WireGuard interface **per tenant** (`wg-t<id>`), unique /30 or /29 per router from `10.200.0.0/16`, with nftables rules so tenant A's tunnel can never reach tenant B.
- **router-gateway** (Node, ~300 LOC) on the hub. It accepts `POST /routers/:id/exec` from NetPort (mTLS client cert + per-request HMAC + timestamp), resolves the router's tunnel IP and credentials (fetched from the NetPort API, or passed encrypted), calls REST/API, and returns structured results. It is stateless; all state stays in NetPort Postgres.
- Onboarding: NetPort generates a RouterOS script per router, which the ISP pastes into the terminal. The script creates the `wireguard` interface + peer (`endpoint=hub:51820`, `persistent-keepalive=25s`), the API user restricted to the hub IP, `/ip service set www-ssl address=10.200.x.1/32`, the `np-expired` profile, and the walled-garden rules. NetPort then probes `GET /rest/system/resource` to mark the router **Connected**.
- Monitor: the hub exports the per-peer `latest-handshake` time. Over 3 min means the router is **Offline**, and command jobs pause (not fail) for that router.

## 3. TR-069 / CWMP with GenieACS (ONTs and TP-Link/Huawei/ZTE CPEs)

- **Components/ports**: CWMP `7547` (CPEs connect here; expose via HTTPS with per-device or shared auth), **NBI `7557` (REST, no built-in auth — never expose; bind to localhost/VPN only)**, FS `7567`, UI `3000`.
- CPEs must be provisioned (OLT OMCI/TR-069 profile or a factory setting) with the ACS URL + credentials. **The ISP controls this, not NetPort.** Ask each pilot ISP what ACS (if any) their ONTs already point to.
- **Set Wi-Fi**: `POST http://acs:7557/devices/<urlencoded-id>/tasks?connection_request&timeout=3000`

```json
{"name":"setParameterValues","parameterValues":[
  ["InternetGatewayDevice.LANDevice.1.WLANConfiguration.1.PreSharedKey.1.KeyPassphrase","N3wPassw0rd","xsd:string"]]}
```

  A 200 response means the task was applied live. **202** means it is queued until the next Inform (no connection request reached the CPE). Report this as "Pending — will apply when the router checks in".

| Data model / vendor | Passphrase parameter (write **one**) |
| --- | --- |
| TR-098 Huawei HG8145V5 / HG8546M / EG8141A5 | `InternetGatewayDevice.LANDevice.1.WLANConfiguration.{i}.PreSharedKey.1.KeyPassphrase` (if both paths reported, use this) |
| TR-098 ZTE F660 / F680A | `InternetGatewayDevice.LANDevice.1.WLANConfiguration.{i}.KeyPassphrase` |
| TR-098 TP-Link (many models) | `InternetGatewayDevice.LANDevice.1.WLANConfiguration.{i}.X_TP_PreSharedKey` |
| TR-181 (newer devices) | `Device.WiFi.AccessPoint.{i}.Security.KeyPassphrase` (SSID at `Device.WiFi.SSID.{i}.SSID`) |

  `{i}` is usually 1 = 2.4 GHz and 5 = 5 GHz on Huawei (verify per model).

- **Algorithm**: (1) `getParameterNames`/refresh the `WLANConfiguration` subtree; (2) pick the path from a per-model mapping table (a GenieACS virtual parameter `VirtualParameters.WifiPassphrase` is a good place for it); (3) set **only** that path in its own task; (4) verify. Per spec, **`KeyPassphrase` reads back empty**, so verify by fault-free task completion plus SSID read-back. Treat faults `9002`/`9003`/`9005`/`9007` as failure with the vendor detail shown to staff.
- **Connection requests** need the ACS to reach the CPE's `ConnectionRequestURL` (usually a private IP). Host GenieACS **on the VPN hub**, with routes into ISP management VLANs, or accept periodic-inform latency (set `PeriodicInformInterval` ≈ 300 s). STUN/TR-111 or XMPP are rarely configured on budget ONTs.
- Cost reference: Splynx charges USD 100/month per 1,000 ACS devices. ACS is a monetisable add-on.

## 4. RADIUS alternative (FreeRADIUS + CoA/Disconnect)

- MikroTik: `/radius add service=ppp,hotspot address=<radius> secret=…`, `/ppp aaa set use-radius=yes accounting=yes interim-update=5m`, `/radius incoming set accept=yes port=3799`, and allow UDP 3799 from RADIUS in the input chain.
- The billing DB is the source of truth. On every login, RADIUS returns Accept with `Mikrotik-Rate-Limit`, **or** Accept into the walled garden (`Mikrotik-Address-List=expired`, or `Framed-Pool=expired`), or Reject.
- **CoA** changes rate-limit live. **CoA cannot change IP pool/address**, so moving to/from the walled garden needs a **Disconnect-Request** and redial.
- Pros: no state drift when a router is offline during a command (the next login is evaluated live); accounting gives usage stats for free. Cons: a RADIUS server must be reachable from every router (over the same VPN hub), there is more onboarding change on the router, and it is a single point of failure for logins.

### 4.1 What Kenyan ISPs/billers actually use (2026)

| Vendor | Approach |
| --- | --- |
| Centipid, Netily/Internetily, Wave Billing, Iterative Billing | FreeRADIUS + walled garden + Disconnect, often plus API for provisioning |
| Metron ISP | RouterOS API (disable secret + kick); RADIUS optional |
| CleverNetworks | MikroTik API v6/v7 + GenieACS TR-069 |
| Bitwave, eBillio | MikroTik integration with auto disconnect/reconnect (method not stated) |

The market splits roughly evenly. **API-direct is simpler to onboard** (one pasted script), which matters for pilots. **RADIUS is more robust at scale.** NetPort should ship API-direct first, behind an adapter interface that admits a RADIUS implementation later.

## 5. Recommended adapter architecture

```ts
interface NetworkAccessAdapter {          // per tenant+router, resolved by IntegrationRegistry
  probe(r: RouterRef): Promise<RouterHealth>;
  getSubscriberState(r: RouterRef, login: string): Promise<ObservedState>;   // secret+active+profile
  applySubscriberState(r: RouterRef, login: string, desired: DesiredState): Promise<ApplyResult>;
  listActiveSessions(r: RouterRef): Promise<Session[]>;
  importSubscribers(r: RouterRef): Promise<ImportedSecret[]>;               // onboarding from /ppp/secret
}
interface CpeWifiAdapter {                // MikroTikRest | MikroTikApiV6 | GenieAcs
  readWifi(cpe: CpeRef): Promise<{ ssids: WifiBand[] }>;
  setWifi(cpe: CpeRef, change: { band?: '2g'|'5g'|'all'; ssid?: string; passphrase?: string }): Promise<ApplyResult>;
}
type ApplyResult =
  | { status: 'applied'; verifiedAt: Date }
  | { status: 'queued'; reason: 'device_offline' | 'awaiting_inform' }
  | { status: 'failed'; code: string; detail: string; retryable: boolean }
  | { status: 'unknown'; reason: 'timeout' };       // reconcile, never assume success
```

**Desired-state model.** The billing service writes `subscriber_service_state.desired = active | suspended` with a reason and version. The `router-commands` BullMQ queue converges `observed` to `desired`. A reconciler job (every 5 min per router, plus on tunnel reconnect) diffs desired vs observed for all subscribers and enqueues fixes. This handles routers that were offline when a payment landed.

**Safety rails:**
- **Concurrency 1 per router** (BullMQ group key = routerId), a global limit per hub, and a cap of **≤5 REST calls/s per router**. Bulk suspensions run batched and paced, never 1,000 calls at midnight.
- **Kill switch + dry-run.** A per-tenant "report-only" mode logs intended suspensions without applying them. Pilots start in this mode for 1–2 cycles, which mirrors Metron's approach.
- **Blast-radius guard.** If one run would suspend more than X% (default 20%) of a tenant's subscribers, pause and require admin confirmation. This protects against clock, timezone, or billing bugs.
- **Grace period + quiet hours.** Default grace is 24–72 h; suspensions are not applied 21:00–07:00 unless the tenant opts in.
- **Idempotent operations.** Look up by `name`, not cached `.id` (`.id`s change after a reboot or re-add); `PATCH` to the target value; kick only when the state changed.
- **Rollback** for Wi-Fi: store the previous passphrase encrypted for 24 h (staff-visible restore). For profile changes, store the previous profile name on the record.
- **Audit**: every command records who/what triggered it, the request (secrets redacted), the response, and the duration. Display the timeline on the subscriber page.
- **Honest UI**: the states are `Applied ✓` (verified by read-back), `Pending (router offline since 10:42)`, `Failed: <reason>`, and `Unknown — checking`. **Never show "Reconnected" until read-back confirms it.**
- **Credential hygiene**: per-router API users, passwords encrypted at rest, rotation supported, and never logged.

## Sources

- MikroTik REST API: https://help.mikrotik.com/docs/spaces/ROS/pages/47579162/REST+API ; https://manual.mikrotik.com/docs/developer-guides/rest-api/
- MikroTik API (8728/8729): https://manual.mikrotik.com/docs/developer-guides/api/
- MikroTik Wi-Fi (wifi package, security.passphrase, 7.13 rename): https://manual.mikrotik.com/docs/wireless/wifi/ ; legacy security profiles: https://mikrotikdocs.fyi/wireless/security-profiles/
- Render networking limits (single HTTP port, private network, workers can't receive): https://render.com/docs/web-services.md , https://render.com/docs/private-network , https://render.com/docs/private-services
- WireGuard needs TUN/NET_ADMIN; userspace netstack option: https://kituwa.com/pages/linux-foss-wireguard , https://xray-internals.hidandelion.com/protocols/wireguard.html
- GenieACS Wi-Fi paths: https://forum.genieacs.com/t/unable-to-change-huawei-ont-password/1880 , https://forum.genieacs.com/t/setting-up-wifi-password-on-huawei-cpe/1478 , https://forum.genieacs.com/t/code-to-change-wifi-password/2603 , https://forum.genieacs.com/t/setting-up-genieacs-for-tp-link/2024
- Atomic SetParameterValues failures (Huawei/ZTE): https://freeacs.net/guides/huawei-ont-wifi-password
- RADIUS CoA/Disconnect on MikroTik: https://iterativebilling.com/blog/mikrotik-pppoe-billing-setup-guide ; walled garden pattern: https://www.metronisp.com/blog/automate-mikrotik-pppoe-suspension-on-payment
- Kenyan vendor approaches: https://www.metronisp.com/network-aaa , https://netily.co.ke/features/pppoe-billing , https://quickwave.co.ke/products/wave-billing/ , https://clever.co.ke/ispbilling/ , https://centipidbilling.com/kenya
- Splynx ACS pricing: https://splynx.com/pricing/
