# NetPort design system

This is the reference for anyone building NetPort screens: the marketing site (`/`), the subscriber portal (`/app`), the ISP admin console (`/admin`) and the platform console (`/platform`). Tokens live in `src/index.css` and `tailwind.config.ts`. If something here disagrees with the code, the code wins; fix this file.

---

## 1. Principles

1. **Specific over generic.** Every screen should only make sense for an ISP in Kenya. Show the M-Pesa receipt code, the PPPoE account, the Paybill, the area name. If a block of copy or UI would fit any SaaS product, rewrite it.
2. **Money is sacred.** Amounts are always `KES 2,500` with tabular figures, right-aligned in tables, never rounded silently, never coloured green just for being money. Every payment shows its M-Pesa receipt code.
3. **Calm by default, loud only for exceptions.** Most of the UI is ink on paper. Colour is reserved for state (paid, overdue, suspended) and the one primary action on a screen.
4. **Dense for staff, roomy for subscribers.** Admin screens are for people working a queue all day: compact rows, keyboard-friendly, lots on screen. The subscriber portal is for one person on a cheap Android phone: big tap targets, one task per screen.
5. **Light on the wire.** Subscribers are on prepaid data and patchy 3G/4G. Every kilobyte of JS and every image in `/app` must earn its place.
6. **Honest.** No invented stats, testimonials or logos. Sample data in product illustrations is labelled "Sample data".

---

## 2. Colour

Palette name: **Ink & Patch-cord** (December 2026). Near-black ink on white does the work; one loud colour, patch-cord yellow `#FFD500`, marks the brand and the few things that must be seen. No gradients, no purple, no glow. Inside an ISP's portal and console the ISP's own colour replaces ink as `--primary`.

All values are HSL channels in CSS variables so Tailwind can apply opacity (`bg-primary/10`). An ISP's colour is set at runtime through `--tenant-*` variables (`src/lib/branding.ts` `tenantVars()`), which also pick readable text and a lighter dark-theme variant. **Never hard-code a hex in components**; use `primary`, `signal` and the semantic tokens.

### Brand and neutrals (light theme)

| Token | Tailwind | Value | Use |
|---|---|---|---|
| `--background` | `bg-background` | `#FAFAFA` | Page background |
| `--foreground` | `text-foreground` | `#14171A` ink | Body text, ink surfaces |
| `--card` | `bg-card` | `#FFFFFF` | Cards, tables, inputs, dialogs |
| `--surface-sunken` | `bg-surface-sunken` | `hsl(220 6% 95%)` | Table headers, wells, tab lists |
| `--muted-foreground` | `text-muted-foreground` | `hsl(220 6% 37%)` | Secondary text (6.5:1 on white) |
| `--border` / `--border-strong` | `border` / `border-border-strong` | `hsl(220 7% 88%)` / `hsl(220 6% 74%)` | Hairlines / outline buttons, checkboxes |
| `--primary` | `bg-primary` | ink `hsl(220 13% 11%)`, or the ISP's colour | Primary actions, links (underlined), focus |
| `--primary-hover` / `--primary-soft` | | ink lighter / `hsl(220 8% 93%)` | Hover; selected rows and soft buttons |
| `--signal` | `bg-signal` | `#FFD500` | Brand mark, highlights, "expires soon" chips. Ink text only, never white |

### Semantic states

| Token | Text/solid | Soft background | Meaning |
|---|---|---|---|
| `success` | `#20794F` | `bg-success-soft` | Paid, active, resolved, online |
| `warning` | `#B15E07` | `bg-warning-soft` | Pending, expiring, SLA close, awaiting callback |
| `danger` (= `destructive`) | `#C7372B` | `bg-danger-soft` | Failed, expired, suspended, overdue, offline |
| `info` | `#2B62AB` | `bg-info-soft` | Open, processing, outage notices |

All four solid colours pass WCAG AA (4.5:1) as text on white and on Paper. Use the soft background with the solid colour as text for badges and alerts; use solid fills only for destructive buttons.

### Charts

`chart-1` blue, `chart-2` amber, `chart-3` teal, `chart-4` clay, `chart-5` violet, `chart-6` grey. Use them in order. Revenue is always `chart-1`. Don't use red/green to mean "series A/B"; those are reserved for state. In Recharts: `stroke="hsl(var(--chart-1))"`.

### Dark theme

`.dark` on `<html>` swaps every token: near-black background `hsl(220 9% 8%)`, and yellow `hsl(50 100% 54%)` as the primary with ink text. Preference is **light / dark / system** via `ThemeProvider` (`next-themes`, storage key `netport-theme`); `public/theme.js` applies it before first paint (allowed by the security policy, unlike an inline script). The marketing site and legal pages are light only (`useLightPage`). Test both themes for any app component.

---

## 3. Typography

| Role | Family | Where |
|---|---|---|
| UI / body | **Archivo Variable** 400 to 700 | Everything in the app |
| Display | **Archivo Variable** 700 at normal width, tight letter spacing | Marketing headlines (`.mk-h1`, `.mk-h2`), the one big number on an empty dashboard. **Not** for in-app page or card titles |
| Mono | **IBM Plex Mono** 400, 500 | M-Pesa receipt codes, account numbers, IPs, MACs, router names, prices on the landing page |

Self-hosted through `@fontsource` packages imported in `src/main.tsx`: no Google Fonts request, so no third-party font host in the security policy and nothing leaks visitors' addresses. Classes: `font-sans` (default), `font-display`, `font-mono`.

### Marketing site

`src/components/landing/landing.css`, scoped under `.mk`. The page tells one story: a payment on a Sunday, followed along a yellow patch cord over a photo of Nairobi flats, then the jobs NetPort takes over. Rules:

- The cord is the only decoration and the only big use of yellow. It moves once, can be replayed, and stays still for people who ask for less motion.
- Headlines say what happens ("Paid on a Sunday. Back online. Nobody called you."), never adjectives. Sentences a busy ISP owner would say.
- Real screenshots from `public/site/` with made-up data, and say so. No invented customers, numbers or logos. Photos are credited in the footer.
- Pairs and lists instead of rows of icon cards. No gradients, glow, badges above headings or numbered steps.
- For ISP owners only: **Log in** and **Start free** in the header; staff and customers never start here.
- Nothing may shift while loading: Archivo is preloaded and `Archivo Fallback` in `src/index.css` has its measurements.

### Scale

| Name | Class | Size / line height | Use |
|---|---|---|---|
| Display L | `font-display text-display-lg` | 60/61 | Marketing hero only |
| Display M | `font-display text-display-md` | 44/46 | Marketing section titles |
| Display S | `font-display text-display-sm` | 32/35 | Mobile section titles |
| Page title | `text-2xl font-semibold tracking-tight` | 24/32 | App page heading (`h1`) |
| Section | `text-lg font-semibold` | 18/28 | Card groups |
| Card title | `CardTitle` (`text-base font-semibold`) | 16/22 | Card headers |
| Body | `text-sm` (admin) / `text-base` (portal) | 14/20, 16/24 | Default text |
| Small | `text-xs` | 12/16 | Table meta, helper text |
| Micro | `text-2xs` | 11/16 | Sidebar group labels (uppercase) |
| Eyebrow | `.eyebrow` | 12, uppercase, 0.08em | Above section titles |

### Numbers

- Add `num` (tabular, lining figures) to every amount, count, timer, date column and ID. Or use `<Money amount={2500} />` from `@/components/ui/money`.
- Use `code-id` or `font-mono` for receipt codes (`TKB4H7Q2XP`) and account numbers (`RF-0412`).
- Format KES with `toLocaleString("en-KE")`: `KES 2,500`. No decimals unless the value has cents.
- Dates: `Thu 27 Nov`, `27 Nov 2026`, times in 24h `09:41`. Relative time ("12 min ago") only for things under 24 hours old, with the absolute time in a tooltip.

---

## 4. Space, shape, elevation, motion

- **Spacing**: Tailwind's 4px scale. Card padding `p-5` mobile / `p-6` desktop. Page gutters come from `.container` (20px mobile, 32px desktop, max 1240px). Vertical rhythm between sections in app pages: `space-y-6`.
- **Radius**: base `--radius` = 10px. `rounded-md` 8px (small controls), `rounded-lg` 10px (buttons, inputs), `rounded-xl` 14px (cards), `rounded-2xl` 18px (dialogs, feature panels). Don't go fully round except pills, avatars and switches.
- **Elevation**: `shadow-xs` on cards and buttons, `shadow-md` for popovers, `shadow-lg` for dialogs and the hero preview. Shadows are low and ink-tinted. **No coloured glows.**
- **Borders before shadows**: separate things with a 1px `border` first.
- **Motion**: `duration-fast` (120ms) for hovers, `duration-base` (180ms) for state changes, `duration-slow` (280ms) for panels. Easing `ease-standard`. No bounce, no parallax, no scroll-triggered reveals. `prefers-reduced-motion` disables animations globally in `index.css`.
- **Focus**: every interactive element shows a visible 2px ring in the primary colour (`focus-visible:ring-2 ring-ring`) or the global outline. Never remove focus styles without replacing them.

---

## 5. Components

Import from `@/components/ui/*`. APIs are standard shadcn; only the styling changed.

### Buttons (`Button`)

| Variant | When |
|---|---|
| `default` | The single primary action on a screen or dialog ("Renew", "Save plan", "Resolve 14 tickets") |
| `outline` | Secondary actions next to a primary |
| `ghost` | Toolbar and row actions, icon buttons |
| `soft` | Low-emphasis positive actions inside cards ("Add plan") |
| `secondary` | Neutral filled, e.g. "Cancel" in dense toolbars |
| `destructive` | Irreversible actions: refund, delete, suspend. Always behind a confirm dialog |
| `link` | Inline text actions |
| `hero` | Legacy: now an ink button. Don't use in new code |

Sizes: `sm` (32px) for dense tables and toolbars, `default` (40px) for admin forms, `lg` (44px) for **all subscriber-portal actions** (minimum touch target), `xl` (48px) for marketing CTAs and the portal's main "Renew" button. Labels are verbs that say what happens: "Send M-Pesa prompt", not "Submit". Put the amount in payment buttons: "Pay KES 2,500".

### Inputs (`Input`, `Textarea`, `Select`)

- 44px tall on mobile, 40px on desktop, 16px text on mobile (stops Android/iOS zoom).
- Always a visible `<Label>` above. Placeholder is an example, not a label: `0712 345 678`.
- Phone fields: `type="tel"`, `inputMode="numeric"`, accept `07…`, `01…`, `+254…` and normalise to `2547…` server-side.
- Errors: set `aria-invalid="true"` (the border turns red) and show the message below in `text-sm text-danger`, saying how to fix it: "Enter a Safaricom number like 0712 345 678".

### Cards (`Card`)

White, 1px border, `rounded-xl`, `shadow-xs`. Use for grouping, not decoration. Don't nest cards inside cards; use a `border-t` divider or `bg-surface-sunken` well instead.

### Badges

- `Badge` variants: `default` (primary soft), `success`, `warning`, `danger`, `info`, `neutral`, `signal`, `outline`, `solid`, plus `secondary` / `destructive` for compatibility.
- **Status badges**: use `StatusBadge` from `@/components/ui/status-badge`. It maps state keys to tone and label so every screen says the same thing:

| Domain | State → badge |
|---|---|
| Payment | `completed`/`paid` → **Paid** (success) · `pending` → **Pending** (warning) · `awaiting_callback` → **Awaiting M-Pesa** (warning) · `processing` → **Processing** (info) · `failed` → **Failed** (danger) · `manual` → **Manual** (info) · `reversed`/`refunded` (neutral) |
| Subscription | `active` (success) · `expiring` (warning) · `grace` (warning) · `expired` (danger) · `suspended` (danger) · `paused`/`cancelled` (neutral) · `lead` (info) · `trial` (primary) · `past_due` (warning) |
| Ticket | `open` (info) · `in_progress` (primary) · `waiting` → **Waiting on subscriber** (warning) · `breached` → **SLA breached** (danger) · `resolved` (success) · `closed` (neutral) |
| Router | `online` (success) · `degraded` (warning) · `offline` (danger) |

  Every badge has a text label and a dot. Colour is never the only signal. The older `components/shared/StatusBadge` is legacy; migrate to the ui one when you touch a screen.

### Tables (`Table`) and data-dense admin guidance

- Header row: `bg-surface-sunken`, 36px tall, 12px medium muted text, no uppercase.
- Body rows: 44px minimum, 14px text, hover tint `bg-accent/50`, selected `bg-primary-soft`.
- Alignment: text left, **numbers and money right** with `num`, status badges left, row actions right in a ghost `sm` icon button with a tooltip.
- Column order for payments: Time · Subscriber (name + account below in muted) · Plan · M-Pesa code (mono) · Amount (right) · Status · actions.
- Put filters above the table in one row: search (subscriber name, phone, account, receipt code), status select, date range. Show the active filter count and a "Clear" link.
- Paginate or virtualise beyond 50 rows; show "Showing 1–50 of 1,284".
- Bulk actions appear in a bar that replaces the filter row when rows are selected: "14 selected · Resolve and notify · Clear".
- On screens under `md`, collapse tables into stacked list rows (name + amount on line 1, meta + badge on line 2) rather than horizontal scrolling, except for wide reporting tables.
- Empty filtered results: "No payments match these filters" plus a "Clear filters" button.

### Dialogs, sheets and drawers

- `Dialog` for confirmations and short forms (max ~5 fields). Title is a question or an action: "Suspend RF-0412?" Body says the consequence in one sentence. Primary button repeats the verb: "Suspend".
- `Sheet` (right side) for record detail and edit in admin, so the list stays in place.
- `Drawer` (bottom) for actions in the subscriber portal on phones.
- Overlay is a 40% ink scrim with a slight blur.

### Tabs

Segmented style on a sunken track. Use for 2–5 peer views of the same record (Overview · Payments · Tickets · Router). Don't use tabs for primary navigation.

### Sidebar (admin, platform)

Plain rail (`bg-sidebar`); the active item is a light grey fill with a bar in the primary colour on its left. Group labels in `text-xs font-semibold`, normal case. Badge counts (open tickets) use `bg-signal` with ink text. Keep to ~10 top-level items; group the rest under "Settings".

### Empty states

Use `EmptyState` from `@/components/ui/empty-state`. One icon, a title that says what's missing, one sentence on what to do, one button.

- Good: **No routers yet** · "Connect a MikroTik so NetPort can suspend and restore subscribers automatically." · [Connect router]
- Bad: "Nothing here! 🎉"

### Loading skeletons

- Use `Skeleton` shaped like the real content (rows of the right height, a block where the number will be). Never a centred spinner for a whole page.
- For buttons doing work, keep the label and add a spinner: "Sending prompt…". Disable the button.
- M-Pesa STK flows: show the waiting state explicitly ("Check your phone and enter your M-Pesa PIN") with a 60s countdown and a "Didn't get the prompt?" fallback that shows Paybill + account number for manual payment.

### Toasts (`sonner` / `toast`)

- For confirmations of something the user just did: "Plan updated", "Prompt sent to 0712 345 678".
- Never for errors the user must act on; put those inline next to the field or as an `Alert`.
- One line, no exclamation marks, include the object: "Ticket #4821 resolved".
- `Alert` variants: `default`, `info`, `success`, `warning`, `destructive` for persistent on-page notices (outages, Paybill disconnected, trial ending).

---

## 6. Subscriber portal (`/app`): mobile-first rules

Most subscribers use entry-level Android phones (360–412px wide) on prepaid data.

- Design at **360px first**. Single column. Bottom navigation with at most 4 items (Home · Pay · Support · Account).
- Home answers three questions above the fold: what plan do I have, when does it expire, how do I pay. The Renew button is `size="xl"`, full width, with the amount in the label.
- Show the Paybill/Till number and the account number with a copy button on the pay screen, so subscribers can pay from the SIM menu if the STK prompt fails.
- Tap targets ≥ 44px; 8px minimum between them.
- Body text 16px. Never below 12px.
- **Keep JS light**: no chart libraries, no framer-motion, no carousels in `/app`. Lazy-load anything below the first screen. Target < 150 KB gzipped JS for the first portal route.
- No images except the ISP logo (SVG or < 10 KB PNG). Icons via lucide (tree-shaken).
- Every network action has an offline/slow state: optimistic where safe, otherwise clear "Still waiting…" copy after 5 seconds.
- Kiswahili-friendly: keep strings in one place and short enough to survive translation (Swahili runs ~20% longer).

---

## 7. Admin (`/admin`) and platform (`/platform`) consoles

- Desktop-first (1280–1440), usable at 768px.
- Page header: `h1` page title (`text-2xl font-semibold`), one-line description in `text-sm text-muted-foreground`, actions on the right.
- Overview pages lead with the few numbers that drive action today: collected today (KES), subscribers expiring in 3 days, open tickets breaching SLA, routers offline. Each links to the filtered list.
- Use `chart-*` colours; keep charts to line/bar; label axes in KES and dates.
- Destructive or money-moving actions (refund, manual payment, suspend, role change) require a confirm dialog and are written to the audit log; say so in the dialog ("This will be recorded in the audit log").
- Platform console uses the same tokens; distinguish it with the page title prefix "Platform" and a `neutral` badge, not a different colour scheme.

---

## 8. Voice and copy

Plain, confident, local. Write like a capable operations manager in Nairobi talking to another one.

- Say **KES**, **M-Pesa**, **Paybill**, **Till**, **account number**, **PPPoE**, **MikroTik**, **your subscribers** (to ISPs) and **your plan / your internet** (to subscribers).
- Use "subscribers" for the ISP's end customers and "customers" only for ISPs paying NetPort.
- Short sentences. Active voice. Numbers as digits. Sentence case for every heading and button.
- Be specific: "Payment received. You're back online until 27 Dec." not "Success!"
- Errors say what happened and what to do: "M-Pesa didn't confirm this payment yet. If you paid, enter the M-Pesa code from your SMS."
- No hype words: supercharge, seamless, revolutionary, unlock, leverage, effortless, next-generation, all-in-one, cutting-edge, game-changing.
- No emoji in product UI.

---

## 9. Avoid the AI-template look: checklist

Before shipping any screen, check none of these are present:

- [ ] Purple/blue gradients, gradient text, mesh blobs, glassmorphism panels, coloured glows
- [ ] A centred hero with a pill badge, gradient headline and two buttons, followed by a 3×2 grid of icon cards
- [ ] Icons in rounded squares above two lines of vague text ("Fast", "Secure", "Reliable")
- [ ] Emoji as icons or decoration
- [ ] Invented stats ("10,000+ ISPs", "99.99% uptime"), fake testimonials, fake customer logos, stock photos
- [ ] Copy that would fit any product ("Supercharge your workflow", "All-in-one platform")
- [ ] Everything centred; prefer left-aligned headings with an asymmetric layout
- [ ] Uniform `rounded-2xl` + `shadow-lg` on everything; most things are bordered and flat
- [ ] Bouncy spring animations, fade-up-on-scroll for every block
- [ ] Generic placeholder data ("John Doe", "$99", "Acme Inc"); use Kenyan names, KES, real formats like `TKB4H7Q2XP` and `RF-0412`, and label it "Sample data" in marketing visuals
- [ ] Lorem ipsum or "Coming soon" sections

What we do instead: product UI built in code with real formats, one deep surface per page at most, hairline borders, a single warm marigold highlight, serif display headlines on marketing only, and copy that names the ISP's actual problems.

---

## 10. File map

| Path | What |
|---|---|
| `src/index.css` | All CSS variables (light + dark), base styles, `.num`, `.code-id`, `.eyebrow`, reduced-motion rules |
| `tailwind.config.ts` | Token → class mapping (colours, fonts, radius, shadows, motion) |
| `src/components/ui/*` | shadcn components restyled to the system; plus `status-badge`, `money`, `empty-state` |
| `src/components/shared/BrandLogo.tsx` | `BrandLogo` and `BrandMark` (SVG, theme-aware) |
| `public/logo.svg`, `public/logo-mark.svg`, `public/favicon.svg` | Logo files |
| `src/config/pricing.ts` | KES pricing tiers, trial terms, helpers (`formatKes`, `tierForSubscribers`) |
| `src/config/site.ts` | Company contact emails and public routes |
| `src/components/landing/*` | Marketing page sections and legal layout |
