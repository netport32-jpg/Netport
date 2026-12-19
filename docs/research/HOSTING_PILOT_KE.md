# Hosting options for a Kenya pilot — NetPort

_Researched: 23 Nov 2026. Stack needs: NestJS API + BullMQ worker + Postgres + Redis, **always-on** (M-Pesa Daraja does not retry callbacks), wildcard/custom domains for tenant portals, separate VPN-hub VPS for MikroTik/TR-069. FX used: **USD 1 ≈ KES 130**._

## 0. Recommendation (now → next)

| Horizon | Stack | Why |
| --- | --- | --- |
| **Pilot now** | **Vercel Pro (SPA) + Render Frankfurt (API, worker, Postgres, Key Value) + small EU or Nairobi VPS for VPN hub** | Already blueprinted in-repo (`render.yaml`, `docs/DEPLOYMENT.md`, `DEPLOYMENT_VERCEL_RENDER.md`). Paid Render instances do not sleep. Closest Render region to Kenya is Frankfurt (~125 ms RTT). Wildcard `*.netport.co.ke` and ISP custom domains are a solved path on Vercel. |
| **Next step (after 1–3 paying pilots)** | Either (a) keep Render and add a second API instance before GA, or (b) **move API/worker to Fly.io `jnb` (Johannesburg)** for ~50–60 ms RTT, with managed Postgres in a Fly MPG region (`fra`/`ams`) or keep Postgres on Render/Neon until Fly MPG lands in Africa. Optionally put the **VPN hub on a Nairobi VPS** (Lineserve / Angani / Truehost Kenya / HostPinnacle) so router tunnels stay in-country. |

**Do not** use Free Render (or any sleep-to-zero PaaS) anywhere Daraja callbacks land. **Do not** put the WireGuard/L2TP hub on Render or Vercel.

---

## 1. Hard requirements checklist

| Need | Implication |
| --- | --- |
| Nest + Postgres + Redis + worker | Prefer platforms with first-class background workers and Redis `noeviction` (BullMQ). |
| No sleep | Paid always-on web; Free tiers that spin down lose M-Pesa callbacks permanently. |
| Wildcard / custom domains | Frontend CDN/platform that issues wildcard TLS (DNS-01) + per-tenant custom domains. |
| VPN hub (UDP/TUN) | Separate VPS; not available on Render web/private services. |
| Kenya users | Closest hyperscaler hubs ≈ Johannesburg (~51 ms) / Cape Town (~64 ms); Frankfurt/Amsterdam ≈ 125–132 ms (SEACOM-style paths). |

---

## 2. Provider comparison

### 2.1 PaaS (app + managed DB)

| Provider | Africa / KE-relevant region | Always-on | Nest + worker + PG + Redis | Wildcard / custom domains | Pilot cost (order of magnitude) | Verdict for NetPort |
| --- | --- | --- | --- | --- | --- | --- |
| **Vercel + Render** (current) | Render: **Frankfurt** (no Africa). Vercel: global CDN edge. | Paid yes; Free web **sleeps ~15 min** | Yes — Blueprint already defined | Vercel wildcard + Domains API for ISP custom hosts; API custom domain on Render | **≈ USD 100–130/mo** platform (+ SMS + hub VPS) | **Use for pilot** |
| **Railway** | Regions: US West/East, **EU West (Amsterdam)**, Singapore — **no Africa** | Paid Hobby/Pro always-on; Free sleeps | Yes (services + PG/Redis templates) | Custom domains supported; wildcards are DIY/DNS | Pro **$20** + usage; rough Nest stack often **~$40–90/mo** depending on RAM | Viable alternative if you want one vendor; latency to KE ≈ Amsterdam (~132 ms). Usage bill can surprise. |
| **Fly.io** | **`jnb` Johannesburg** (Africa); also `fra`, `ams`. **Managed Postgres (MPG) not in `jnb`** today | Machines can stay up; avoid auto-stop for API | Yes (Machines + volumes or MPG elsewhere + Redis) | Custom domains + certs; multi-tenant wildcards need care | Compute in `jnb` has **~1.3×** US price; Africa egress **$0.12/GB** | **Best latency PaaS for KE**; good **next** move for API. Ops heavier than Render. |
| **AWS Lightsail** | **No Africa region** (closest often Frankfurt or Singapore) | Always-on VMs / managed DB | Self-manage Nest+Redis or Lightsail DB | You own Nginx/Caddy + certs (or ALB) | Instance from **$5**; managed DB from **$15**; realistic full stack **~$50–90** + ops | Fine for hub/VPS, weak as primary app host for KE latency/ops. |
| **DigitalOcean** | No Kenya; Amsterdam/Frankfurt/etc. | Droplets / App Platform always-on (paid) | App Platform or Droplets + Managed PG (**from $15**) + Managed Valkey/Redis | Domains + certs on App Platform / DO LB | Droplet **~$6–24** + managed PG **$15+** → often **~$40–80** DIY | Solid DIY; more sysadmin than Render. Good hub candidate. |
| **Hetzner Cloud** | EU (Falkenstein/Nuremberg/Helsinki); US/SG — **no Africa** | Always-on | DIY Docker Compose (Nest×2, PG, Redis) | Caddy/Traefik + DNS | **CX23 ≈ €5.99/mo** (EU); full stack one box **~$15–25** or split boxes | **Best price for VPN hub** (or cheap DIY staging). Not managed Postgres. |
| **Contabo** | Primarily EU (and selected US/Asia); not a Kenya PoP | Always-on VPS | DIY | DIY | Very cheap (e.g. Cloud VPS 4 **≈ €4.40/mo**) | Budget DIY only; weaker reputation for support/SLA vs Hetzner/DO for production money systems. |
| **Safaricom Cloud** | **Kenya (in-country)** | Always-on | DIY VMs | DIY | From **KES 7,840/mo** (2 vCPU / 8 GB) | Expensive for pilot; useful if a large ISP demands data-in-Kenya later. |
| **Local KE VPS** (Lineserve, Angani, Truehost Kenya VPS, HostAfrica KE, HostPinnacle, etc.) | **Nairobi** (~3–9 ms from KE ISPs when truly local) | Always-on | DIY | DIY | Often **KES 1,000–2,600/mo** for small/mid VPS | Excellent for **VPN hub** and optional later in-country API; verify the plan is actually Nairobi (some brands sell EU/US under a .co.ke site). |

### 2.2 Latency snapshot (Nairobi → region)

Approximate public RTT guidance (cable geometry; measure yourself from Safaricom fibre/4G):

| Destination | Approx RTT | Providers |
| --- | --- | --- |
| Nairobi DC / KIXP | ~3–9 ms | Lineserve, Angani, Truehost Kenya VPS, Safaricom Cloud, HostAfrica KE, … |
| Johannesburg | ~51–59 ms | Fly.io `jnb`; Azure ZA North; (not Lightsail) |
| Cape Town | ~64–79 ms | AWS `af-south-1` (EC2, not Lightsail) |
| Frankfurt / Amsterdam | ~125–132 ms | Render FRA, Railway AMS, Hetzner/DO/Contabo EU, Lightsail Frankfurt |

Sources: SEACOM-style matrices summarised in [Choosing a VPS Region When Your Users Are in Kenya](https://www.ai-agentsplus.com/blog/choosing-a-vps-region-when-your-users-are-in-kenya); [pingcloud Kenya regions](https://pingcloud.io/best-region-by-country/kenya/); [Fly regions](https://docs.fly.io/reference/regions).

---

## 3. Pilot cost sheets (illustrative)

### A. Recommended: Vercel + Render + hub (Frankfurt)

Aligned with existing research (`DEPLOYMENT_VERCEL_RENDER.md`):

| Item | USD/mo |
| --- | --- |
| Render Pro workspace (7-day PITR when needed) | 25 |
| API `0.5c-512mb` | 7 |
| Worker `0.5c-512mb` | 7 |
| Postgres `0.5c-1g` + ~10 GB storage | ~22 |
| Key Value 256 MB (`noeviction`) | 10 |
| Vercel Pro (1 seat) | 20 |
| VPN hub VPS (Hetzner CX / DO / KE VPS) | 6–15 |
| Object storage backups (R2) | 1–3 |
| **Platform subtotal** | **≈ 98–110** (**≈ KES 13k–14k**) |

SMS (Africa's Talking) is pass-through / marked up to ISPs, not platform fixed cost. Register Safaricom+Airtel sender ID once (**KES 14,100** on AT).

### B. Railway (Amsterdam) — alternative

| Item | Notes |
| --- | --- |
| Pro subscription | $20 (includes $20 usage credit) |
| API + worker + Postgres + Redis | Usage: RAM $10/GB-mo, CPU $20/vCPU-mo, volume $0.15/GB |
| Rough always-on pilot | Often lands **~$50–100/mo** if you size carefully; spikes if you over-allocate |
| Domains | Custom domains OK; multi-tenant wildcards less turnkey than Vercel |
| Africa | No; ~Amsterdam RTT |

Docs: [Railway pricing](https://docs.railway.com/pricing), [plans](https://docs.railway.com/pricing/plans).

### C. Fly.io Johannesburg — next-step latency play

| Item | Notes |
| --- | --- |
| Machines in `jnb` | ~1.303× Ashburn compute ([Fly pricing](https://fly.io/pricing.md)) |
| MPG | **Not available in `jnb`** today — put DB in `fra`/`ams` MPG or keep external Postgres |
| Egress to Africa | **$0.12/GB** |
| SPA | Still fine on Vercel CDN |
| Hub | Prefer Nairobi VPS so WireGuard peers stay local |

### D. Cheap DIY (Hetzner / Contabo / Lightsail Frankfurt)

One or two VMs + Caddy + Docker Compose can undercut PaaS (**~$20–40/mo**), but you own upgrades, Postgres backups, Redis eviction policy, and zero-downtime deploys. Acceptable for **VPN hub** and staging; **risky** as the sole money path for M-Pesa unless you already run that ops muscle.

### E. Kenya-in-country (Safaricom / Lineserve / HostPinnacle)

| Provider | Entry signal | Role |
| --- | --- | --- |
| [Safaricom Virtual Servers](https://business.safaricom.co.ke/products/virtualservers) | From **KES 7,840/mo** | Enterprise / data residency story |
| [Lineserve](https://www.lineserve.net/blog/cloud-providers-in-kenya) (local survey) | Cloud from ~**KES 1,485/mo** | Hub / future API |
| [HostPinnacle VPS](https://www.hostpinnacle.co.ke/hosting/vps-hosting/) | From **KES 1,100/mo** (confirm DC is Nairobi) | Hub candidate |
| [Truehost Kenya VPS](https://www.lineserve.net/blog/cloud-providers-in-kenya) | From ~**KES 1,400/mo** (Kenya range only) | Hub candidate |
| [Angani](https://www.lineserve.net/blog/cloud-providers-in-kenya) | From ~**KES 1,000/mo** | Hub / local cloud |

---

## 4. Domains (wildcard + custom)

| Piece | Pilot approach |
| --- | --- |
| `*.netport.co.ke` subscriber/staff portals | **Vercel** wildcard cert via Vercel nameservers or `_acme-challenge` NS delegation ([Vercel SSL](https://vercel.com/docs/domains/working-with-ssl)) |
| `api.netport.co.ke` | Render (or Fly) custom domain; **Daraja callbacks hit API origin only** — never proxy through Vercel |
| `portal.isp.co.ke` | Per-tenant CNAME → Vercel Domains API; store in `tenant_domains` |
| Alternative all-on-VPS | Caddy/Traefik + Let's Encrypt DNS-01 for wildcards — more ops |

---

## 5. Decision matrix (short)

| If you optimise for… | Choose |
| --- | --- |
| Ship pilots this month with least rework | **Vercel + Render FRA + hub VPS** |
| Lowest RTT to Kenyan phones/staff | **Fly `jnb` API** (+ Nairobi hub) |
| Lowest cash burn / learning Docker ops | **Hetzner or KE VPS** DIY (accept ops risk) |
| “Data in Kenya” procurement checkbox | **Safaricom Cloud or Nairobi VPS** for hub/API later |
| Single PaaS bill without Africa | Railway AMS or Render FRA |

---

## 6. Sources

- Render pricing / regions / free spin-down: https://render.com/pricing · https://render.com/docs/regions · https://render.com/docs/free
- Render Blueprint / Key Value `noeviction`: https://render.com/docs/blueprint-spec · https://render.com/docs/key-value
- Vercel multi-tenant / SSL: https://vercel.com/docs/platforms/multi-tenant-platforms/quickstart · https://vercel.com/docs/domains/working-with-ssl
- Railway pricing / regions: https://docs.railway.com/pricing · https://docs.railway.com/pricing/plans · https://railway.com/guides/best-multi-region-hosting-platforms-2026.md
- Fly.io regions / pricing / Africa egress: https://docs.fly.io/reference/regions · https://fly.io/pricing.md · https://fly.io/blog/the-region-consolidation-project/
- Lightsail regions / pricing: https://docs.aws.amazon.com/lightsail/latest/userguide/understanding-regions-and-availability-zones-in-amazon-lightsail.html · https://aws.amazon.com/lightsail/pricing/
- DigitalOcean Postgres pricing: https://docs.digitalocean.com/products/databases/postgresql/details/pricing/
- Hetzner locations / cloud: https://docs.hetzner.com/cloud/general/locations/ · https://www.hetzner.com/cloud
- Contabo pricing: https://contabo.com/en-us/pricing/
- Safaricom Cloud VMs: https://business.safaricom.co.ke/products/virtualservers
- Kenya local cloud survey (Lineserve, Oct 2026): https://www.lineserve.net/blog/cloud-providers-in-kenya
- HostPinnacle VPS: https://www.hostpinnacle.co.ke/hosting/vps-hosting/
- Kenya ↔ region latency context: https://www.ai-agentsplus.com/blog/choosing-a-vps-region-when-your-users-are-in-kenya · https://pingcloud.io/best-region-by-country/kenya/
- In-repo: `docs/research/DEPLOYMENT_VERCEL_RENDER.md`, `docs/DEPLOYMENT.md`, `render.yaml`
