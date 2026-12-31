# NetPort hub

A hub is a small Linux VPS (Nairobi, ideally two in different data centres) that routers connect to.
It runs three things:

| Part | What it does |
| --- | --- |
| **WireGuard `wg0`** | Encrypted tunnel from every router. Each router gets one `/32` from `ROUTER_TUNNEL_CIDR`; WireGuard binds that address to the router's key. |
| **FreeRADIUS** (`freeradius/`) | Routers ask it at every PPPoE/hotspot login. It asks the NetPort API (`/radius/*`), then checks the password itself (PAP / CHAP / MS-CHAPv2). Per-router secrets are looked up by tunnel address. It writes the address each packet really came from in `NetPort-Tunnel-IP` (own dictionary, so the field can't arrive in a packet, and any copy is removed first); the API compares it with what the router says. |
| **Control service** (`service/`) | Called by the NetPort API: adds, checks and removes router keys, sends RADIUS disconnects (suspend / restore / plan change), and relays RouterOS REST calls into the tunnel. Stdlib-only Node. |

## Set up a hub (≈15 minutes)

1. **VPS**: Ubuntu 24.04, 1 vCPU / 1 GB is enough for ~2,000 routers. Open UDP 51820 (WireGuard) to the world. Keep everything else closed.
2. **WireGuard**
   ```sh
   apt install -y wireguard
   wg genkey | tee /etc/wireguard/hub.key | wg pubkey > /etc/wireguard/hub.pub
   cat > /etc/wireguard/wg0.conf <<CONF
   [Interface]
   Address = 10.64.0.1/16          # hub #2 uses 10.64.0.2/16
   ListenPort = 51820
   PrivateKey = $(cat /etc/wireguard/hub.key)
   SaveConfig = true
   # Routers of different ISPs must never reach each other, only this hub.
   PostUp = iptables -I FORWARD -i wg0 -j DROP
   PostDown = iptables -D FORWARD -i wg0 -j DROP
   CONF
   systemctl enable --now wg-quick@wg0
   ```
   A router may only use RADIUS and ping on the hub, nothing else that runs there. Allow your own SSH address first, or you lock yourself out:
   ```sh
   ufw default deny incoming
   ufw allow from <your IP> to any port 22 proto tcp
   ufw allow 51820/udp
   ufw allow in on wg0 to any port 1812,1813 proto udp
   ufw allow from <API egress IP> to any port 443 proto tcp
   ufw enable
   ```
   ufw lets ping through by default. Sign in with SSH keys only, and turn on automatic updates (`apt install unattended-upgrades`).
3. **Secrets**: generate two 48-character tokens (`openssl rand -hex 24`):
   - `NETPORT_HUB_TOKEN` = the API's `HUB_API_TOKEN` (hub → API).
   - `HUB_CONTROL_TOKEN` = the API's `VPN_RELAY_TOKEN` (API → hub).
4. **Run**: create `.env` here with `NETPORT_API_URL`, `NETPORT_HUB_TOKEN`, `HUB_CONTROL_TOKEN`, then `docker compose up -d --build`.
5. **Expose the control service** to the API only, over TLS: e.g. Caddy on 443 → `127.0.0.1:8787`, with the API's egress IP allow-listed. Set the API's `VPN_RELAY_URL` to that HTTPS URL.
6. **Tell the API about the hub**: add it to `ROUTER_HUBS` (JSON) with its public host, `hub.pub` key and tunnel IP:
   ```json
   [{"name":"nbo-1","host":"hub1.example.net","port":51820,"publicKey":"<hub.pub>","tunnelIp":"10.64.0.1"}]
   ```

## Second hub

Run the same steps on a VPS in another data centre, with `Address = 10.64.0.2/16` and its own key. Use the **same** `NETPORT_HUB_TOKEN` and `HUB_CONTROL_TOKEN`. Then list both hubs, each with the HTTPS address of its control service:

```json
[{"name":"nbo-1","host":"hub1.example.net","port":51820,"publicKey":"<pub1>","tunnelIp":"10.64.0.1","controlUrl":"https://hub1.example.net"},
 {"name":"nbo-2","host":"hub2.example.net","port":51820,"publicKey":"<pub2>","tunnelIp":"10.64.0.2","controlUrl":"https://hub2.example.net"}]
```

- Let routers **ping the hub's tunnel address** (ICMP on `wg0`): that is how a router notices that no hub answers.
- Routers set up before the second hub existed need the setup command re-run once to use it.
- Every 5 minutes, and once when the control service starts, a hub gets the whole router list, so a rebuilt hub fills itself. See the next part for what is removed.

## Router keys

| Call | What it does |
| --- | --- |
| `GET /hub/peers` | Read only: every key, its address and when it last connected. |
| `POST /hub/peers` | Adds a router. |
| `POST /hub/peers/probe` | Lets a new key connect without an address, to prove it. Nothing it sends is accepted. |
| `DELETE /hub/peers` | Removes one key. |
| `PUT /hub/peers` | NetPort's whole list, with a version, in parts. |

- Only a list that arrived whole removes anything, and an older list than the last one is refused.
- Keys that NetPort cancelled (blocked, replaced, router removed) go at once.
- Keys NetPort does not know stay until a NetPort owner confirmed those very keys (`POST /platform/router-identity/hubs/<name>/confirm-removal`), or switched on automatic removal for that hub (`PUT /platform/router-identity/hubs/<name>`). Even then an empty list, or one that would remove more than 5% of the hub's keys, waits for a person.
- `GET /platform/router-identity` shows each hub's keys against NetPort's, and what was removed in the last 30 days.

## Updating

The API and the hubs can be updated at different times; routers need nothing.

1. **API first.** Every ISP starts on watch-only: nothing is refused, and an older hub keeps working.
2. **Then one hub at a time**, FreeRADIUS and the control service together: `docker compose up -d --build`. Check a login before the next hub.
3. **Watch for at least 7 days**, then switch an ISP to enforce (`PUT /platform/router-identity/isps/<id>`). NetPort refuses while anything is unexplained and says what.
4. **Going back**: put every ISP on watch-only *before* an older hub version runs again, because it does not send the proof.

## Test locally

```sh
docker build -t netport-radius:dev hub/freeradius
cd backend && RUN_FREERADIUS_E2E=1 npx jest test/freeradius   # real FreeRADIUS → API: PAP, CHAP, reject, accounting
cd hub/service && node --test                                  # validation / SSRF / injection guards
```

## Failure behaviour

- **One hub down**: people online stay online. New logins go to the other hub; suspends and router calls from NetPort switch over too.
- **API down, hub up**: the control service answers FreeRADIUS from its cache (`127.0.0.1:8788`). Someone who logged in before gets in again for as long as their package was paid when last checked; everyone else gets no answer and the router retries. Accounting is kept and sent later with its original time (session updates always go in batches, every 10 seconds). Logins are cached in the `hub-cache` volume, encrypted with a key made from `HUB_CONTROL_TOKEN`. `GET /healthz` shows `"api": false` while this is happening.
- **No hub reachable**: after 3 minutes the router lets in paid-up customers from the list it saved (refreshed every 6 hours), and drops that list as soon as a hub answers. Vouchers and packages with fixed hours wait. A suspension made during the outage takes effect when the hub is back.
