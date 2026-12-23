# Router hubs and hosting: what to rent, how to set it up, what it costs

Written 23 December 2026. Prices come from the providers' pages or third-party comparisons found that day; confirm each one at checkout. Shillings use **KES 130 = USD 1**.

## 0. Do this first (before any hub)

Checked in the Render dashboard on 23 Dec 2026:

| What | Now | Problem | Fix | Cost |
| --- | --- | --- | --- | --- |
| Postgres `netport-db` | **Free** plan | **Expires 21 January 2027** and is then deleted. No backups. | Upgrade in Render to **Basic-256mb** ($6) for testing, or **Basic-1gb** ($19) once ISPs pay. Upgrading keeps the data. | $6–19/month + $0.30/GB |
| Key Value `netport-kv` | **Free**, persistence **off** | A restart loses queued jobs (SMS, router commands, reminders). | Upgrade to **Starter 256 MB** ($10), which keeps data on disk. | $10/month |

Until the database is upgraded, everything else is at risk.

---

## 1. What a hub is, and what the server must have

A hub is a small Linux server that every MikroTik connects to over WireGuard. It runs FreeRADIUS (logins) and NetPort's control service (suspend/restore, router commands). The code and steps are in [`hub/README.md`](../hub/README.md). Without a hub, **Set up a router** in the console can't work (`ROUTER_HUBS` is empty).

The server must have:

- **KVM** virtualisation (not OpenVZ/LXC): WireGuard needs the kernel module.
- **Root / SSH access** and **Ubuntu 24.04**.
- A **fixed public IPv4** address, and **UDP 51820** open to the internet.
- 1 vCPU / 1 GB RAM is enough for about 2,000 routers.

### Where should it be?

The API runs in Frankfurt, so every login travels Kenya → Europe once wherever the hub is. Two different reasons decide the location:

| Hub in Nairobi | Hub in Europe (near the API) |
| --- | --- |
| Routers reach it over local links (KIXP), a few ms away. | The hub reaches the API in about 1 ms. |
| **If Kenya's undersea cables are cut** (as in May 2024), routers still reach the hub, and the hub answers returning customers from its cache. | If the cables are cut, routers can't reach the hub at all; after 3 minutes they fall back to their saved list. |
| Kenyan providers: smaller companies, check them before trusting them. | Very reliable, cheap providers. |

**Production answer: one hub in Nairobi and one somewhere else, at two different companies.** If either company has a bad day, routers use the other.

---

## 2. Options, cheapest first

### A. Free, for testing only

| Option | What you get | The catch | Verdict |
| --- | --- | --- | --- |
| **AWS Free plan** (new accounts) | $100 in credits, up to $200, for 6 months. A `t4g.small` or `t3.micro` in **Cape Town** (`af-south-1`) runs on those credits. | Needs a card. Ends after 6 months or when credits run out. | **Best free test.** Close to Kenya, reliable. Set a billing alarm. |
| **Oracle Cloud Always Free** | Small VMs free for ever; Johannesburg region exists. | Oracle **reclaims idle free VMs** (CPU under 20% for 7 days), and a hub is idle most of the time. 2026 reports say free Ampere limits were cut. | Only if you accept that it may be stopped. |
| **Google Cloud free e2-micro** | One small VM free for ever. | **US regions only** (Oregon, Iowa, South Carolina), very far from Kenya. | Works for a lab test, not for real routers. |

### B. Cheap, for testing (about KES 800–1,500 a month)

| Option | Price | Where | Notes |
| --- | --- | --- | --- |
| **Hetzner Cloud CX23** (2 vCPU, 4 GB) | about €5.49 + €0.50 IPv4 (about KES 900) | Germany or Finland | Very reliable, billed by the hour (delete it any time). Next to Render Frankfurt. |
| **HostAfrica C1** (1 vCPU, 1 GB) | KES 480 the first month (promo to 31 Dec 2026), then 960/month | Kenya, per HostAfrica's own page | **Chosen for the pilot.** KVM, root access and a static IP included. |
| **Truehost Kenya Cloud VPS 1** (1 vCPU, 1 GB) | KES 1,400/month **on a 3-year prepay** (about KES 50,400 upfront) | Nairobi | Ask for the monthly price; don't prepay 3 years for a test. |
| **Novahost KVM** (1 core, 2 GB) | from KES 1,200/month | Nairobi | Says KVM and root access. |

### C. Production: two hubs at two companies

| Hub | Suggested | Price | Why |
| --- | --- | --- | --- |
| `nbo-1` | **Lineserve** Linux VPS at Africa Data Centres, Nairobi (1 vCPU, 2 GB, dedicated IPv4, DDoS protection) | about KES 1,620–2,195/month | Tier III data centre in Nairobi, monthly billing. |
| `nbo-2` | **Angani** (Nairobi, own redundant data centres) **or** **Hetzner** (Europe) | Angani about KES 1,000 + VAT; Hetzner about KES 900 | A different company, so one outage can't take both. |

Before paying a Kenyan provider, ask them in writing:
1. Is it **KVM**, with full root?
2. Is the **IPv4 fixed** and dedicated?
3. Is **UDP 51820 inbound** allowed (some block VPN ports)?
4. Monthly price **without** a long prepay, and the price at renewal?
5. Which **data centre**, and do they have a status page?

---

## 3. Setting up a hub

**For the HostAfrica pilot, follow [HUB_PILOT_HOSTAFRICA.md](HUB_PILOT_HOSTAFRICA.md) instead**: exact commands, checks and a test list.

Do this once per hub. Commands are run on the hub over SSH as root.

### 3.1 Secrets (once, shared by every hub)

On your own computer:

```sh
openssl rand -hex 24   # copy as NETPORT_HUB_TOKEN  (hub → API)
openssl rand -hex 24   # copy as HUB_CONTROL_TOKEN  (API → hub)
```

Keep both in your password manager. Never paste them into chat or a ticket.

### 3.2 A name for the hub

Point a DNS record at the hub's IPv4, for example `hub1.netport.co.ke`. No domain yet? For testing use **sslip.io**: `203.0.113.10.sslip.io` resolves to `203.0.113.10` with no setup.

### 3.3 The server

```sh
apt update && apt -y upgrade
apt -y install wireguard ufw unattended-upgrades git
curl -fsSL https://get.docker.com | sh
```

### 3.4 WireGuard

Follow step 2 of [`hub/README.md`](../hub/README.md) exactly. Hub 1 uses `Address = 10.64.0.1/16`, hub 2 uses `10.64.0.2/16`. Keep `/etc/wireguard/hub.pub`; you need it later.

### 3.5 Firewall

```sh
ufw default deny incoming
ufw allow from <YOUR HOME/OFFICE IP> to any port 22 proto tcp   # first, or you lock yourself out
ufw allow 51820/udp                                              # routers
ufw allow in on wg0 to any port 1812,1813 proto udp              # RADIUS, only inside the tunnel
ufw allow 80/tcp                                                 # certificate renewal only
# 443: the API's outbound addresses. Render → netport-api → Outbound tab lists the Frankfurt ranges.
ufw allow from <RENDER FRANKFURT RANGE> to any port 443 proto tcp   # repeat for each range
ufw enable
```

Ping is allowed by ufw's defaults; leave it that way, because routers ping the hub's tunnel address to notice a failure.

Render's shared outbound ranges can change (Render announces it on its status page). If they change, the API can't reach the hub until you add the new range. Render **Pro** ($25/month) can buy fixed outbound IPs for **$100/month**; not worth it yet. The control service also refuses any call without `HUB_CONTROL_TOKEN`.

### 3.6 Run NetPort's hub software

```sh
git clone https://github.com/netport32-jpg/Netport.git /opt/netport
cd /opt/netport/hub
cat > .env <<'ENV'
NETPORT_API_URL=https://netport-api.onrender.com
NETPORT_HUB_TOKEN=<from 3.1>
HUB_CONTROL_TOKEN=<from 3.1>
ENV
chmod 600 .env
docker compose up -d --build
```

The repository is private, so cloning needs a read-only **deploy key** (GitHub → repo → Settings → Deploy keys). Alternatively, copy just the `hub/` folder over with `scp`.

### 3.7 HTTPS for the control service (Caddy)

```sh
apt -y install caddy
cat > /etc/caddy/Caddyfile <<'CADDY'
hub1.netport.co.ke {
  reverse_proxy 127.0.0.1:8787
}
CADDY
systemctl reload caddy
```

Caddy gets and renews the certificate by itself (that's why port 80 is open).

### 3.8 Tell the API about the hub

In Render → `netport-api` → Environment, add these (they redeploy the API):

| Key | Value |
| --- | --- |
| `HUB_API_TOKEN` | the `NETPORT_HUB_TOKEN` from 3.1 |
| `VPN_RELAY_TOKEN` | the `HUB_CONTROL_TOKEN` from 3.1 |
| `VPN_RELAY_URL` | `https://hub1.netport.co.ke` |
| `ROUTER_HUBS` | `[{"name":"nbo-1","host":"hub1.netport.co.ke","port":51820,"publicKey":"<hub.pub>","tunnelIp":"10.64.0.1","controlUrl":"https://hub1.netport.co.ke"}]` |

For the second hub, add a second object to `ROUTER_HUBS` with `tunnelIp` `10.64.0.2` and its own key and `controlUrl`. Routers set up before the second hub existed need **Re-run setup command** once.

### 3.9 Check it works

1. On the hub: `docker compose ps` shows both containers up; then run the token check in step 6 of the pilot guide (`"api": true` in `/healthz` also shows before the first call, so it proves nothing on its own).
2. In the console: Network → Routers & sites → **Set up a router**. The wizard no longer says onboarding is off.
3. Paste the command on a test MikroTik (RouterOS 7). All checks go green.
4. On the hub: `wg show` lists the router as a peer with a recent handshake.
5. Create a test customer, log in with PPPoE, suspend them in NetPort: they drop within seconds. Restore: they come back.

### 3.10 Keep it healthy

- Add a **Ping** monitor for the hub's IP address in a free uptime service. An HTTPS check won't work, because port 443 is open only to Render.
- `unattended-upgrades` installs security updates. Reboot monthly in a quiet hour; routers move to the other hub meanwhile.
- After a rebuild, the API re-adds router peers by itself within 5 minutes.

---

## 4. Vercel and Render: keep them?

**Yes, for now.** They're a good fit for where NetPort is today.

| Question | Vercel (the website and console) | Render (API, database, Redis) |
| --- | --- | --- |
| Load balancing | Automatic. The site is static files on Vercel's worldwide network. | Automatic **between instances** of the API when there are 2 or more. |
| Scale up and down | Nothing to do: handles any traffic. | **Vertical** (bigger instance) on any plan, by choosing a size. **Horizontal autoscaling** (adding instances under load, removing them after) needs the **Pro workspace ($25/month)**. |
| Weak spot | Hobby is for non-commercial use: move to **Pro ($20/month)** once ISPs pay. | Frankfurt is about 150 ms from Kenya. Fine for a console and payments. |

NetPort is built to run as more than one API instance: each instance listens for live updates itself, and queue jobs are shared through Redis. Before turning autoscaling on, run two instances for a day and check that scheduled jobs (reminders, invoices, router checks) run once, not twice.

### When to look elsewhere

| Sign | Option |
| --- | --- |
| Render's monthly bill passes about $300, and you have someone to run servers | **Hetzner + Coolify** (self-hosted): about a third of the price, but you do backups, updates and on-call yourself. |
| You need the API closer to Kenya (under 50 ms), or a contract or regulator requires data in Africa | **AWS Cape Town** (`af-south-1`): managed database and autoscaling, but more complex and pricier. Or a Nairobi provider for the database. |
| Never | Moving just for the sake of it. The current setup scales to hundreds of ISPs with a change of plan, not of provider. |

---

## 5. Monthly cost, by stage

| | **Test now** | **First paying ISPs** | **Growing** (~50 ISPs, ~1,000 routers) |
| --- | --- | --- | --- |
| Vercel | Hobby $0 | Pro $20 | Pro $20 + usage |
| Render workspace | Hobby $0 | Hobby $0 | **Pro $25** (autoscaling) |
| API | Starter $7 (workers inside) | Starter $7 | 1 CPU/2 GB $25, autoscaling 1–3 instances: **$25–75** |
| Worker (separate) | — | Starter $7 | 1 CPU/2 GB $25 |
| Postgres | Basic-256mb **$6** | Basic-1gb **$19** + ~$3 storage | 1 CPU/4 GB **$55** + ~$10 storage |
| Key Value (Redis) | Starter **$10** | Starter $10 | 1 GB **$20** |
| Bandwidth | in plan | in plan | ~$5–15 over 25 GB |
| **Render + Vercel** | **~$23 (KES 3,000)** | **~$66 (KES 8,600)** | **~$185–245 (KES 24,000–32,000)** |
| Router hubs | 1 test hub: **free** (AWS credits) or **KES 900–1,400** | 2 hubs: **KES 2,600–3,600** | 3 hubs: **KES 4,500–6,000** |
| **Total a month** | **~KES 3,000–4,400** | **~KES 11,000–12,500** | **~KES 28,500–38,000** |

Not included: SMS and AI credits (ISPs buy these from you at a markup), Paystack fees on what ISPs pay you, email beyond the free 3,000 a month, the domain.

---

## Sources

- Render pricing (read 23 Dec 2026): https://render.com/pricing
- Render autoscaling and plans: https://render.com/docs/new-workspace-plans, https://docs.render.com/scaling
- Render outbound IPs: https://render.com/docs/outbound-ip-addresses, https://render.com/docs/dedicated-ips
- Vercel Pro: https://vercel.com/docs/plans/pro-plan
- Hetzner 2026 prices: https://docs.hetzner.com/general/infrastructure-and-availability/price-adjustment/, https://northflank.com/blog/hetzner-cloud-server-price-increases
- Kenyan VPS prices: https://www.lineserve.net/ke/vps, https://www.lineserve.net/blog/vps-hosting-kenya, https://truehost.co.ke/vps-hosting/, https://novahost.co.ke/vps-server/, https://angani.co
- AWS Free plan: https://aws.amazon.com/blogs/aws/aws-free-tier-update-new-customers-can-get-started-and-explore-aws-with-up-to-200-in-credits
- Oracle Always Free (idle reclaim): https://docs.oracle.com/en-us/iaas/Content/FreeTier/resourceref.htm
- Google Cloud free e2-micro regions: https://cloud.google.com/free/docs/compute-getting-started
- 2024 East Africa cable cut: https://www.internetsociety.org/resources/doc/2024/2024-east-africa-submarine-cable-outage-report/
