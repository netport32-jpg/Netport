# PWA, embed & branded landing

How ISPs share a branded portal without drowning staff in DNS.

## Primary path (no custom domain)

1. Share `https://{slug}.{TENANT_BASE_DOMAIN}` (shown in **Settings → Your app and your website**).
2. Subscribers and staff open that host → ISP branding + installable PWA.
3. Manifest: `GET {API}/public/manifest/{slug}.webmanifest` (name, `theme_color`, logo icons).
4. Staff invites use a **magic accept-invite link** on the tenant host. Fallback deep link: `/auth/staff?tenant={slug}`.

Custom domains (`portal.yourisp.co.ke`) remain supported for full white-label — optional advanced setup only.

## Android app

Settings → **Android app** turns the portal into an ISP-branded Android app (Trusted Web Activity). Save the package name, run the *Android app (TWA)* GitHub Action, then paste the signing fingerprint. Secrets: [DEPLOYMENT.md](./DEPLOYMENT.md).

## Install page

`/install` on the ISP's address (`/install?tenant={slug}` on NetPort's own address) shows the ISP's logo and one **Install** button. On Android Chrome it uses the browser's install prompt; on iPhone and other browsers it shows the two or three taps needed. If the ISP has published an Android app, its Play Store link comes first. Good for SMS, WhatsApp, posters and the button below.

## Install button on the ISP's own website

**Settings → Your app and your website** gives the ISP:

- Links to share: portal, install page, staff sign-in.
- **Banner** (a strip at the bottom of every page that visitors can close) or **Button** (placed exactly where the code goes), the button's words, and its language (English or Swahili).
- **What is your website built with?** HTML, WordPress, PHP, Laravel, React, Next.js, Vue, Nuxt, Angular, Svelte, Django, Flask, Rails, ASP.NET, Java (Spring/JSP), Node.js (Express), Go, Wix, Shopify, Squarespace, Webflow, Google Tag Manager, or a plain link. Each gets its own steps and code (`src/lib/embed-snippets.ts`), with copy buttons and "Copy as a message for my web developer".

All of them load one script:

```html
<script src="{API_PUBLIC_URL}/public/embed/{tenantSlug}.js" async></script>
<!-- Button mode: put this where the button should appear -->
<div data-netport-install data-label="Get the app"></div>
```

Script options: `data-mode="banner|button"`, `data-label`, `data-lang="en|sw"` (otherwise the page's own `lang`). Placeholders added later (single-page apps) are found too.

- The script is small ES5 with no dependencies, served with `Access-Control-Allow-Origin: *`. The ISP's public branding (name, logo, colour, install link) is written into the script when it is served, so it makes no requests of its own and sets no cookies; `GET /public/embed/{slug}/config` returns the same public fields as JSON. No secrets, no staff tokens.
- Branding changes show up without changing the code.
- A visitor who closes the banner doesn't see it again on that site for 14 days (`np_app_banner_closed` in that site's local storage).
- If the website has a Content-Security-Policy, add the API host to `script-src`, `connect-src` and `img-src`.
- Checked in a real browser from another origin: button in a placeholder added after load, Swahili banner, close remembered.

## Branded landing fields

In **Settings → Brand identity**:

| Field | Notes |
| --- | --- |
| Landing headline | Plain text ≤ 120 chars |
| CTA label | Plain text ≤ 40 chars |
| CTA URL | `https://…` or path `/auth/login` |

Shown on the tenant portal landing and embed banner.

## Why no raw HTML / JS upload

Allowing ISPs to upload arbitrary HTML or JavaScript for the landing page would:

1. Create a stored XSS surface against every subscriber on that host.
2. Break CSP / cookie isolation assumptions for auth.
3. Let a compromised staff account inject malware into customer devices.

NetPort therefore **rejects** custom code uploads. Use sanitized text fields + logo file upload + the embed script.

## Logo upload

`POST /tenant/logo` (multipart field `file`): PNG, JPEG or WebP, up to 2 MB, 128 to 4,000 pixels. No SVG, and no links to pictures on other sites (`LOGO_UPLOAD_ONLY`); a logo linked before that rule keeps working until it is replaced.

The picture is drawn again from its pixels (`backend/src/uploads/images.ts`), so hidden data and metadata are dropped. It is stored as a PNG of at most 512 pixels with two square app icons (192 and 512) that the manifest uses. Replacing or removing a logo deletes the old files. Logos uploaded before this keep the old behaviour (the logo itself is the icon): upload again to get square icons.

- Dev: stored under `UPLOAD_DIR` (default `./uploads`) and served at `/public/uploads/tenants/{id}/…`.
- Prod: optional S3 (`S3_BUCKET` + credentials); public URL via `S3_PUBLIC_BASE_URL` or the API proxy.

Key is stored on `tenant_branding.logo_key`; `logo_url` is derived/updated for clients.

## Security notes

- Landing strings are stripped of tags/control chars server-side.
- Embed script uses `textContent` / attribute assignment — no `innerHTML` of remote HTML.
- Host sites should keep a normal CSP; the snippet only needs `script-src` / `connect-src` to the API origin and `img-src` for the logo.
