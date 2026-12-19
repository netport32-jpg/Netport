# White-label hosts (NetPort)

Subscribers should feel they are using **their ISP’s app**, not NetPort. Tenant resolution is always by hostname — never by asking a subscriber for an ISP slug on a branded surface.

## Host types

| Host | Example | What the SPA shows |
| --- | --- | --- |
| **Apex / www** | `netport.co.ke`, `www.netport.co.ke` | NetPort SaaS marketing + ISP signup |
| **Tenant subdomain** | `acmeisp.netport.co.ke` | ISP branded portal (landing, auth, `/app`) |
| **Custom domain** | `portal.acmeisp.co.ke` | Same ISP portal after DNS verify |
| **Localhost** | `localhost:8080` | Engineers only: `?tenant=slug` or `VITE_DEV_TENANT_SLUG` |

Platform owner login stays on `/auth/platform` (or a reserved `platform.` host). Staff may use `/auth/staff` with a workspace slug on the marketing domain, or open the tenant subdomain / custom domain and skip the slug.

## Resolution order (API)

Unauthenticated calls send `X-Tenant-Slug` and/or `X-Tenant-Host` (browser hostname). The API resolves:

1. **Custom domain** — `custom_domains.hostname` with `status = active` → `tenant_id`
2. **Subdomain** — `{slug}.{TENANT_BASE_DOMAIN}` (reserved labels like `www`, `api`, `staff`, `platform` are ignored)
3. **`X-Tenant-Slug`** — set by the SPA after subdomain / remembered resolve (localhost `?tenant=`)

JWT `tid` wins for authenticated requests.

## Primary path (recommended)

Share `https://{slug}.{TENANT_BASE_DOMAIN}` — branded portal + PWA. No custom DNS for casual staff. See [PWA_EMBED.md](./PWA_EMBED.md) for install, embed snippet, and landing fields.

## DNS for a custom domain (Vercel) — optional

1. ISP admin → **Settings → Custom domain** → add `portal.yourisp.co.ke`.
2. At the DNS provider, create:

   | Type | Name | Value |
   | --- | --- | --- |
   | CNAME | `portal` (or `@` via ALIAS if supported) | `cname.vercel-dns.com` |

   Target is configurable via `CUSTOM_DOMAIN_CNAME_TARGET` (default `cname.vercel-dns.com`).
3. Click **Verify** in Settings. NetPort checks the CNAME and sets status `active`.
4. **TLS:** when `VERCEL_TOKEN` + `VERCEL_PROJECT_ID` are set on the API, Verify also calls the Vercel Domains API to attach the hostname (certificate provisions on Vercel). If those env vars are missing, the UI shows **TLS automation not configured** and you must add the hostname manually in **Vercel → Project → Domains**.

Subscribers then open `https://portal.yourisp.co.ke` — logo, primary color, and app name come from `GET /public/tenant-branding`.

## Env

**Frontend (Vercel)**

```
VITE_API_URL=https://api.netport.co.ke
VITE_TENANT_BASE_DOMAIN=netport.co.ke
# Local only:
# VITE_DEV_TENANT_SLUG=demo
```

**API (Render)**

```
TENANT_BASE_DOMAIN=netport.co.ke
CUSTOM_DOMAIN_CNAME_TARGET=cname.vercel-dns.com
CORS_ALLOW_TENANT_SUBDOMAINS=true
CORS_ALLOW_CUSTOM_DOMAINS=true
PUBLIC_APP_URL=https://netport.co.ke
# Optional TLS automation (see DEPLOYMENT.md):
# VERCEL_TOKEN=
# VERCEL_PROJECT_ID=
# VERCEL_TEAM_ID=
```

Wildcard DNS `*.netport.co.ke` → Vercel. Apex marketing stays on `www` / apex without a tenant slug.

## Gaps (later)

- `staff.` / `platform.` dedicated host routing UX
- Cookie `COOKIE_DOMAIN` strategy if refresh cookies must span apex + custom domains (today host-only cookies are recommended; custom domains share the API origin via CORS)
