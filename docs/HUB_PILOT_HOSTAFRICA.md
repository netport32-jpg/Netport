# Pilot hub on HostAfrica: step by step

One hub for testing. Section 9 adds the second hub after the pilot. Written 23 December 2026.

**Where to type:** 💻 = PowerShell on your computer, in the NetPort project folder. 🖥 = the server, after you sign in with SSH.
Replace `SERVER_IP` with the address HostAfrica gives you. `HUB_NAME` is **`hub1.netport.co.ke`** (step 3).

## 1. Order the server

Page: https://hostafrica.ke/servers/linux-vps-servers/

| Choice | Pick |
| --- | --- |
| Plan | **Linux Cloud C1** (1 vCPU, 1 GB, 20 GB): KSh 480 the first month, then KSh 960. C2 (2 GB, KSh 800 then 1,600) if you want more room. |
| Billing | **Monthly**. Don't prepay a year for a pilot. |
| Location | **Kenya** |
| Operating system | **Ubuntu 24.04**. The site says only "Ubuntu", so check the version. 22.04 also works. |
| Management | Self-managed (standard) |
| Extras | None: no control panel, extra IP or Windows |

Ask their support before paying:

> Hello. I want the Linux Cloud C1 VPS in Kenya. Please confirm: 1) it is hosted in a Kenyan data centre, 2) Ubuntu 24.04 is available, 3) I can run WireGuard, and inbound UDP port 51820 is not blocked, 4) the IPv4 address is static, 5) the refund period for a VPS.

Their pages disagree on refunds (3 days, 2 weeks or 30 days), so **do steps 2 to 7 within 3 days of ordering**.

## 2. First sign-in and SSH key

💻 Create a key, only if you don't have one. Press Enter for the file name and set a passphrase:

```powershell
ssh-keygen -t ed25519
```

💻 Copy the public key to the server. It asks for the server password from HostAfrica's email:

```powershell
Get-Content $env:USERPROFILE\.ssh\id_ed25519.pub | ssh root@SERVER_IP "mkdir -p ~/.ssh && tr -d '\r' >> ~/.ssh/authorized_keys && chmod 700 ~/.ssh && chmod 600 ~/.ssh/authorized_keys"
```

💻 Sign in. It should no longer ask for the server password:

```powershell
ssh root@SERVER_IP
```

If HostAfrica gives you a user other than `root`, use that name, then run `sudo -i` after signing in. Step 5 also needs `root` access with the key.

🖥 Only once the key works, turn off password sign-in. **Keep this window open and test a second one before closing it:**

```sh
echo 'PasswordAuthentication no' > /etc/ssh/sshd_config.d/00-netport.conf
systemctl restart ssh
```

## 3. Choose the hub's name

Routers save this name, so changing it later means re-running the setup command on each router.

In Cloudflare → **netport.co.ke** → **DNS** → **Records**, add: type **A**, name `hub1`, IPv4 `SERVER_IP`, proxy **DNS only** (grey cloud). With the orange cloud on, routers can't connect.

💻 Check it shows your server's address:

```powershell
nslookup HUB_NAME
```

## 4. Prepare the server

🖥 Updates, tools, Docker and 2 GB of swap (1 GB of memory is tight while building):

```sh
apt update && apt -y upgrade
apt -y install wireguard iptables ufw unattended-upgrades caddy curl
curl -fsSL https://get.docker.com | sh
fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile
echo '/swapfile none swap sw 0 0' >> /etc/fstab
```

🖥 WireGuard:

```sh
umask 077
wg genkey | tee /etc/wireguard/hub.key | wg pubkey > /etc/wireguard/hub.pub
cat > /etc/wireguard/wg0.conf <<CONF
[Interface]
Address = 10.64.0.1/16
ListenPort = 51820
PrivateKey = $(cat /etc/wireguard/hub.key)
SaveConfig = true
PostUp = iptables -I FORWARD -i wg0 -j DROP
PostDown = iptables -D FORWARD -i wg0 -j DROP
CONF
systemctl enable --now wg-quick@wg0
umask 022
wg show
```

`wg show` must list `interface: wg0` and `listening port: 51820`. Never share `hub.key`; `hub.pub` is safe to share.

🖥 Firewall. Get the addresses first: Render → **netport-api** → **Connect** → **Outbound**.

```sh
ufw default deny incoming
ufw limit 22/tcp
ufw allow 51820/udp
ufw allow 80/tcp
ufw allow in on wg0 to any port 1812,1813 proto udp
ufw allow from RENDER_RANGE_1 to any port 443 proto tcp
ufw allow from RENDER_RANGE_2 to any port 443 proto tcp
ufw enable
ufw status
```

Add one `443` line for each range Render lists. If HostAfrica's control panel has its own firewall switched on, allow TCP 22, 80, 443 and UDP 51820 there too. Locked out? Use the console in HostAfrica's client area.

## 5. Install the NetPort hub

💻 From the NetPort project folder:

```powershell
scp -r hub root@SERVER_IP:/opt/netport-hub
```

Do this after `https://api.netport.co.ke/health` opens in your browser. If the domain isn't switched over yet, use `https://netport-api.onrender.com` below; it keeps working.

🖥 Create the settings and both secrets on the server:

```sh
cd /opt/netport-hub
umask 077
cat > .env <<ENV
NETPORT_API_URL=https://api.netport.co.ke
NETPORT_HUB_TOKEN=$(openssl rand -hex 24)
HUB_CONTROL_TOKEN=$(openssl rand -hex 24)
ENV
umask 022
docker compose up -d --build
docker compose ps
```

The first build takes a few minutes. Both `radius` and `control` must show **Up**.

🖥 HTTPS. Put your real name in the first line:

```sh
HUB=HUB_NAME
printf '%s {\n  reverse_proxy 127.0.0.1:8787\n}\n' "$HUB" > /etc/caddy/Caddyfile
systemctl restart caddy
sleep 20; curl -s --resolve "$HUB:443:127.0.0.1" "https://$HUB/healthz"
```

It must print `{"ok":true,...}`. If it doesn't, run `journalctl -u caddy -n 30`.

## 6. Connect NetPort to the hub

🖥 Show the values. **Don't send this output to anyone or paste it into a chat:**

```sh
cat /opt/netport-hub/.env; cat /etc/wireguard/hub.pub
```

In Render → **netport-api** → **Environment**, add all four, then save **once** (it redeploys):

| Key | Value |
| --- | --- |
| `HUB_API_TOKEN` | the value of `NETPORT_HUB_TOKEN` |
| `VPN_RELAY_TOKEN` | the value of `HUB_CONTROL_TOKEN` |
| `VPN_RELAY_URL` | `https://HUB_NAME` |
| `ROUTER_HUBS` | `[{"name":"nbo-1","host":"HUB_NAME","port":51820,"publicKey":"HUB_PUB","tunnelIp":"10.64.0.1","controlUrl":"https://HUB_NAME"}]` |

`HUB_PUB` is the whole `hub.pub` line, including the `=` at the end. A mistake in `ROUTER_HUBS` makes the new version fail to start; Render then keeps the old one running, so correct it and save again.

🖥 When the deploy is live, check that the API accepts the hub:

```sh
. /opt/netport-hub/.env
curl -s -o /dev/null -w '%{http_code}\n' -H "Authorization: Bearer $NETPORT_HUB_TOKEN" "$NETPORT_API_URL/radius/client?ip=10.64.255.254"
```

| Answer | Meaning |
| --- | --- |
| `404` or `400` | **Good.** The token is accepted; that router just doesn't exist. |
| `401` | `HUB_API_TOKEN` and `NETPORT_HUB_TOKEN` differ. |
| `503` | `HUB_API_TOKEN` isn't set, or the deploy hasn't finished. |

(`"api":true` in `/healthz` is not enough: it also shows before the first call.)

## 7. Connect one test MikroTik

Use a **spare router**, not one serving customers. It needs RouterOS 7 and working internet. Save a backup first (Winbox → Files → Backup).

1. In NetPort: **Network → Routers & sites → Set up a router**. Follow the wizard.
2. Paste the command it gives you into the router's Terminal (Winbox → New Terminal). It expires after 30 minutes.
3. Wait for the checks to turn green.
4. 🖥 `wg show` lists the router with a recent `latest handshake`.

## 8. Pilot test list

Run it for 1 to 2 weeks before real customers. Use test customers and small amounts.

| # | Do this | Pass when |
| --- | --- | --- |
| 1 | PPPoE sign-in with a test customer | Online at the right speed |
| 2 | Hotspot sign-in | Online |
| 3 | Wrong password | Refused |
| 4 | Suspend the customer in NetPort | Drops within seconds |
| 5 | Restore the customer | Can sign in again |
| 6 | Change the package | New speed applies |
| 7 | Let a short package expire | Disconnected |
| 8 | Pay by M-Pesa, once your paybill is connected | Reconnected without staff |
| 9 | Switch the router off for 5 minutes | Shown offline, an outage opens, then recovers |
| 10 | 🖥 `reboot` the hub | Router and logins return without help |
| 11 | 🖥 `docker compose stop` in `/opt/netport-hub` for 10 minutes, then `docker compose start` | Online customers stay online |
| 12 | Leave it for 7 days | No unexplained drops |

**If something fails**

| Problem | Look here |
| --- | --- |
| Router never connects | `wg show` has no handshake: UDP 51820 is blocked by HostAfrica or by the router's own network |
| Connected, but sign-in fails | `docker compose logs --tail 50 radius` and repeat the check in step 6 |
| Sign-in works, but suspend does nothing | Render can't reach port 443: compare the ranges in `ufw status` with Render's Outbound list |
| Wizard says setup isn't switched on | `ROUTER_HUBS` is missing or the deploy failed |

**Watching it:** add a free uptime monitor of type **Ping** to `SERVER_IP`. An HTTPS monitor won't work, because port 443 is open only to Render.

**Undo everything:** clear the four Render settings and cancel the server. No code changes are involved. Test routers then need their backup restored.

## 9. After the pilot: the second hub

Rent it from a **different company**. Repeat steps 1 to 5 with these differences:

- WireGuard `Address = 10.64.0.2/16`, with its own new key.
- Its own name (`hub2…`).
- **Copy the same two tokens** from hub 1's `.env`; don't generate new ones.
- `ROUTER_HUBS` lists both hubs, the second with `"name":"nbo-2"`, `"tunnelIp":"10.64.0.2"` and its own `publicKey`, `host` and `controlUrl`.
- On each pilot router's menu, choose **Re-run setup command** once.
- Test it: stop hub 1. New logins must still work.

Before real customers, also upgrade the Render database and Redis: the free database has no backups and expires on 21 January 2027.
