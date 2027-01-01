# Network / router control

Aligned with `docs/research/ROUTER_CONTROL.md` and owner decision N1–N10.

## Topology

Render **cannot** host a VPN hub (no inbound UDP / TUN). Production path:

```
Billing / access queue (Render worker)
        │  HTTPS + bearer
        ▼
VPN_RELAY_URL  (router-gateway on hub VPS)
        │  WireGuard / L2TP into ISP
        ▼
NAS (MikroTik REST) / CPE / GenieACS NBI
```

Set `VPN_RELAY_URL` and `VPN_RELAY_TOKEN`. When unset (lab only), the API dials NAS/CPE hosts directly.

Relay request headers forwarded by `MikrotikRest`:

- `X-Target-Host`, `X-Target-Port`, `X-Target-Tls`
- `X-Target-User`, `X-Target-Password`
- `Authorization: Bearer <VPN_RELAY_TOKEN>`

## PPPoE suspend / restore

BullMQ `access` queue. Suspend = disable secret **and** remove `/ppp/active` (or hotspot equivalent). Restore = re-enable + kick. Look up by `name`, never cached `.id`.

### RADIUS mode (the default for new routers)

NetPort decides every login (`POST /radius/authorize`); the router stores nothing about entitlement.

| Event | What happens |
| --- | --- |
| Period ends (+ grace) | Billing tick marks the subscription expired and queues `suspend` → hub `Disconnect-Request`. The next login is accepted into the walled garden (`Mikrotik-Group = np-expired`, 1 h session) so the pay page works. |
| Customer pays | `restore` → Disconnect; the next login gets the package rate. |
| Package change while online | `set_profile` → hub **CoA-Request** (`Mikrotik-Rate-Limit`, `Session-Timeout`): new speed, no drop. If the router NAKs, falls back to a disconnect. |
| Data cap | Reply carries `Mikrotik-Total-Limit`/`-Gigawords` for what is left this period; once used up, the package's FUP speed (or the walled garden). |
| Time window | Outside the package window the login is walled (`outside_window`). |
| Static IP | An account with a static address (set on the account or brought in by the importer) gets `Framed-IP-Address` on PPPoE while its package is live. A lapsed account gets a pool address instead, so the pay-page redirect still works. |

Rate limits are written from the router's side: `rx/tx` = **upload/download** of the subscriber (`5M/20M` = 20 down, 5 up), with optional burst `rate burst-rate burst-threshold burst-time`.

Quiet hours (21:00–07:00 in the ISP's timezone) delay automatic cut-offs for day/month packages only; hourly and hotspot packages always end on time. They are fixed and separate from the quiet hours for messages, which each ISP sets under Settings → Messages.

Hub endpoints: `POST /hub/disconnect`, `POST /hub/coa` (rate limit strictly validated, no attribute injection).

### When NetPort can't be reached (S10)

Three layers, each taking over when the one before it fails:

1. **Two hubs.** The setup script adds both as RADIUS servers and tunnels. The API tries the other hub when one doesn't answer, but only repeats a router command if the first hub never reached the router.
2. **Hub cache.** If the API is down, the hub answers logins it accepted before, until the package ends (see [hub/README.md](../hub/README.md#failure-behaviour)).
3. **Survival mode on the router** (setup script v3). `np-grace-refresh` downloads `GET /r/agent/grace.rsc` every 6 hours: paid-up PPPoE and hotspot customers with their speed and end time. `np-survival` pings the hubs each minute; after 3 minutes without an answer it adds those customers as local logins, and removes them when a hub answers. Routers → the router's line shows how many customers are covered and when the list was saved.

Left out on purpose: vouchers, packages with fixed hours and anyone whose time has ended. Data caps and device limits aren't enforced in survival mode. Routers on script v1 or v2 need the setup command re-run once.

### Which router is speaking

Every RADIUS request carries two addresses: the one the router writes itself (`NAS-IP-Address`) and the one the hub proved (`NetPort-Tunnel-IP`, tied to the router's WireGuard key). `src/radius/router-identity.ts` compares them for sign-in, accounting, accounting batches and the secret lookup.

| Proof | Address the router gives | Watch-only (default) | Enforce |
| --- | --- | --- | --- |
| This router | The same, or none | Accepted | Accepted |
| This router | Belongs to no router | As an unknown router | Accepted as the proven router, with a warning |
| This router | Belongs to another router | Recorded only | Refused, urgent alert |
| None, or a cancelled key | Any | Recorded only | Refused |

The setting is per ISP (`router_identity_settings`). Daily counts per router are in `router_identity_daily`; staff see them on the router's row, NetPort owners in `GET /platform/router-identity`. An ISP that goes back from enforce to watch-only raises an alert after 72 hours.

**Keys** (`router_credentials`). A tunnel key belongs to one router on the whole platform.

- *First setup*: the key counts at once. A key that belongs to another router, or was cancelled, is refused; the next setup command makes the router create its own.
- *Setup again with a different key* (after a factory reset): the hub lets the key connect without an address first. It replaces the old one when the router connected.
- *New keys…*: a second set (key, address, RADIUS secret, check-in token) beside the first. The command moves the router and goes back by itself when no hub answers within a minute. After the move the old set works 24 more hours. A set that did not connect in 30 minutes is cancelled.
- *Block this router…*: every set ends at once. The row shows each hub as confirmed or waiting; after 10 minutes of waiting there is an alert. Only a new setup command brings the router back.

Which keys a hub removes, and the safe order for updates: [hub/README.md](../hub/README.md#router-keys).

### API mode: reconciler

Routers without RADIUS keep their own secrets, so anything that happened while one was unreachable is put right from NetPort's records:

- Every 30 min for API routers seen in the last 15 min, and immediately when a router reports in after a gap of 10+ min.
- Reads `/ppp/secret` and `/ip/hotspot/user` (`name,disabled,profile`), diffs against entitlement, queues `restore` / `suspend` / `set_profile` (idempotent per 30-min window).
- Never creates or deletes secrets: missing ones and unknown ones are reported only.
- Blast-radius guard: if more than 20% of accounts (and more than 10) would be suspended, suspensions are skipped and audited (`access.reconcile_suspensions_paused`).

### Usernames (§24)

Usernames are unique per ISP (not per router), so RADIUS can identify a subscriber anywhere in the network. When staff leave the username blank, it is generated from the ISP's policy (Settings → Usernames & passwords): tokens `{prefix}`, `{seq:n}`, `{account}`, `{phone}`, `{phone_last6}`, `{first_name}`, `{site_code}`, `{random:n}`; passwords numeric / letters+numbers (no look-alikes) / same as username (warned). Sequences come from `tenant_counters` (atomic upsert).

## Hotspot: captive portal, devices, anti-tethering (S4, MASTER_PLAN §5)

**Journey.** The router's `login.html` (served by `GET /r/portal/:nasId/login.html`, fetched by the onboarding script) sends an unauthenticated device to `${PORTAL_PUBLIC_URL}/hotspot/<nasId>` with `mac`, `ip`, `login` (the router's login URL), `orig`, `err` and, when the router offers CHAP, `cid`/`cch` (the octal-escaped `$(chap-id)`/`$(chap-challenge)` hex-encoded in the page; without JS a meta refresh still gets there).

| Step | What happens |
| --- | --- |
| Pick + pay | `POST /portal/:nasId/purchase` checks the router can take an STK prompt and the package is a hotspot package **before** creating anything, then finds/creates the customer by phone (one phone = one account), ensures a hotspot service account (username from the §24 policy) and sends one STK prompt (idempotency key per page; a retry never prompts twice). |
| Wait | The page polls `POST /portal/session/status` (token in the body, never in a URL). It survives a reload (sessionStorage) and goes on waiting through network drops. |
| Paid | The device's MAC is bound to the account **only after payment** (binding at purchase would let anyone attach a MAC to someone else's number). The response is a login: username = password = MAC, or the CHAP answer `md5(chap-id + MAC + challenge)` when the router sent a challenge. The browser then makes a GET request to the router's `login` URL. The account password never reaches the browser; it goes to the phone owner once by SMS. |
| Next visit | RADIUS accepts the MAC by itself (`login-by mac,cookie,…`, `mac-auth-mode=mac-as-username-and-password`) while the package is live; a bound device shown the portal anyway gets one-tap **Connect**. |
| New phone / "Already paid?" | `POST /portal/:nasId/claim` sends an SMS code (same answer whether or not the number is a customer), `…/claim/verify` binds this device. |

**Device limits.** Devices are children of the account (`subscriber_devices`, unique MAC per ISP). Binding beyond the package's device limit is refused. The portal then lists the account's devices (masked MACs) and lets the verified owner remove one; removal disconnects that device's live session through the hub. A username/password login on a hotspot binds its device within the same limit, or is rejected with a "Remove one on the Wi-Fi page" message. Sessions from devices no longer bound stop counting at once. Staff see and remove devices on the customer page; subscribers name/remove their own in the app.

**Anti-tethering.** Packages with *anti-tethering* make RADIUS add `Mikrotik-Address-List = np-no-tether`; the onboarding script installs `/ip firewall mangle chain=postrouting out-interface=<hotspot> dst-address-list=np-no-tether action=change-ttl new-ttl=set:1`, so traffic a phone re-shares (hotspot/tethering) dies at the next hop while the phone itself is unaffected.

**Designs (§30.1).** Admin → Wi-Fi portal: three templates (Clean, Bold, Venue), editor with live phone/tablet/laptop preview (same renderer and CSS as the portal, sandboxed iframe), EN/SW copy, section order, colours with a WCAG 4.5:1 text check (enforced server-side too). A router uses its own design, else its site's, else the default, else Clean.

**Bundle.** `portal.html` + `src/portal/` is a separate Vite page with no React: about 27 KB uncompressed in total, system fonts only (the walled garden blocks font CDNs). Vercel rewrites `/hotspot/*` to it with its own CSP (no `upgrade-insecure-requests`, so the router's `http://` login URL works) and `Referrer-Policy: no-referrer`.

## Access vouchers on the router (S5, MASTER_PLAN §5.5 / §30.2)

Vouchers need no router change beyond the hotspot setup above: the code is typed into the router's own login page (or arrives from the card's QR, `http://<hotspot dns-name>/login?username=<code>&password=<code>`), and RADIUS decides.

| Step | What happens |
| --- | --- |
| Access-Request | No account has that username, so `/radius/authorize` looks the code up (case and spacing ignored). The password the router checks is the code itself, or the PIN for *code + PIN* batches. Wrong codes count against the device; 15 minutes of lock-out follows repeated misses. |
| Checks | Batch voided, voucher expired or used up, wrong router/site for the batch, or the device limit reached: each gets a plain message on the login page. |
| Accept | `Session-Timeout` up to the voucher's end, the package's `Mikrotik-Rate-Limit`, and data-cap attributes as for packages. |
| First session | The clock starts (first-use vouchers) and the device's MAC is bound **when accounting says the session started**, never on the Access-Request alone, so a mistyped PIN can't start anyone's time. |
| Coming back | A bound device reconnects by MAC (`login-by mac`) without the code while the voucher runs. |

Resellers' vouchers work the same way; the reseller's sale only changes who holds the voucher.

## Wi-Fi password

Adapters: MikroTik CPE REST (`/interface/wifi` or legacy wireless) and GenieACS TR-069. Rate-limited (**3 changes per CPE per hour**); HTTP throttle is a soft second line. Status is honest (`queued` → `running` / `queued_at_device` → `applied` | `failed` | `skipped`). ACS HTTP 202 = pending until next inform (surfaced as `queued_at_device`).

Subscriber path (feature flag `routerSelfService`, default on):

`RouterPage` → `POST /me/router/wifi-password` → `access_commands` (`set_wifi_password`) → access worker → `MikrotikCpeAdapter` / `GenieAcsAdapter` via `VPN_RELAY_URL` (or direct in lab). Poll `GET /me/router/commands/:id` until terminal.

Staff path: `POST /customers/:customerId/router/wifi-password` (permission `network.manage`).

## How Wi-Fi password change works for an ISP

End-to-end setup so a subscriber can change their own Wi-Fi passphrase from the portal:

1. **VPN hub VPS** — Run WireGuard (RouterOS v7) or L2TP/IPsec (v6) into the ISP core, plus the small **router-gateway** that exposes HTTPS `/rest` forwarding. Render workers cannot join the tunnel.
2. **API / worker env** — Set `VPN_RELAY_URL` (gateway base URL) and `VPN_RELAY_TOKEN` on the Render **access** worker (and API if it dials routers in lab). Optional: `GENIEACS_URL` (+ credentials) when using TR-069 CPEs.
3. **Core NAS (optional for Wi-Fi, required for PPPoE suspend)** — Admin → Routers & NAS → Add NAS (host = tunnel IP, API user/password). Click **Test** (`POST /network/nas/:id/test`) to confirm identity over the relay.
4. **Least-privilege API user on each CPE** — On MikroTik CPE: group with `read,write,api,rest-api`, address restricted to the hub tunnel IP; enable `www-ssl` (REST). Prefer a dedicated user, not the admin account.
5. **Assign CPE to the customer** — Admin customer Network / Routers: vendor, adapter `mikrotik_rest` or `tr069_genieacs`, management IP (reachable via tunnel), API credentials (or ACS device id), SSID. Adapter `none` = not remotely manageable (self-service disabled for that router).
6. **Feature flag** — Settings → enable **Router self-service** (`routerSelfService`). When off, the portal hides My router and `POST /me/router/wifi-password` returns `ROUTER_SELF_SERVICE_DISABLED`.
7. **Verify** — Subscriber opens **My router**, sets a new password (8–63 printable ASCII), confirms. UI shows **Queued** → **Applying…** / **Queued on router** → **Applied** or **Failed**. Recent commands stay honest; do not treat “queued” as success.

Without VPN relay + a managed CPE row, subscribers see “No router linked” or “Self-service not available” — password change cannot complete in production.

## NAS reachability

Use **Test** on each NAS (`POST /network/nas/:id/test`) — probes `/system/identity` through the same relay path as live commands. There is no separate fleet health agent; offline status and `lastError` on the NAS row are the operational signal.

## GenieACS

`GENIEACS_URL` points at the hub's NBI (never public). CWMP stays on the hub.

## Switching from another billing system (MASTER_PLAN §29)

Routers → **Switch from another system**:

1. **Scan (read-only).** A single-use command (30 min) downloads `GET /r/d/<token>.rsc`. It runs
   `/export terse show-sensitive` and uploads the file in 16 KiB chunks
   (`POST /r/discovery/part/<n>/<size>`, raw bytes, bearer token), then `finish`, then deletes its
   temp file. It changes nothing on the router, and the e2e test checks that the script makes no
   config changes. Needs RouterOS 7.13+ (`/file read`).
2. **Report.** The parser (`backend/src/network/takeover/`) never evaluates input. It lists the
   other biller's RADIUS servers, VPN tunnels, schedulers/scripts calling out, walled-garden
   hosts, custom hotspot pages and router logins, ignoring NetPort's own `np:`/`np-` items and
   hosts. PPP profiles map to packages (by name, then speed); phone and name are guessed from
   secret comments.
3. **Import.** PPPoE users become customers plus service accounts with their **current
   passwords**, so nobody reconfigures a router. It is idempotent by username, and each user
   gets its own transaction. Optionally keeps people online until a date (they already paid the
   old system); otherwise they get an invoice. No SMS is sent.
4. **Cutover.** The generated script **disables** (never removes) each foreign component, with a
   one-paste rollback. Every value is escaped for RouterOS.

The raw export holds every PPP password. It is stored encrypted with the tenant's AAD, never
returned by the API, and purged after 7 days (`purge-discoveries` job).

## When NetPort, Redis or the database is down

- Customers already online stay online: the MikroTik holds the PPPoE session.
- The hub lets known customers log in from its own encrypted cache while the API is away, and keeps accounting to send later.
- Logins and logouts reach NetPort at once. Updates of running sessions are gathered on the hub and sent every 10 seconds, 200 at a time (`POST /radius/accounting/batch`). Update the API before the hubs: an older API refuses batches, and the hub keeps them until it can send.
- The pay-page proxy on port 8099 answers expired customers only (setup script version 4). Re-run the setup command once on routers set up before that.
- A router command whose queue job was lost stays in `access_commands`; `drain` sends it within 2 minutes of Redis coming back. A payment is credited even if Redis is down.
