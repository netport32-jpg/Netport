# NetPort API contract (UI agents)

Base URL: `VITE_API_URL` (local default `http://localhost:3000`). Money is **integer KES**. Timezone **Africa/Nairobi**. List endpoints return `{ data, meta: { page, limit, total, hasMore } }`.

## Session

Every login / refresh / invite-accept returns:

```ts
{
  accessToken: string;       // memory only; Authorization: Bearer
  expiresAt: string;         // ISO
  role: "subscriber" | "staff" | "platform_owner";
  user: { id, ispId, fullName, email, phone, accountNumber, status, createdAt };
  tenant: { id, slug, name, status } | null;  // null for platform_owner
  permissions: string[];     // staff AND-checked codes; empty for others
  staffRoles: { id, name, slug }[];
}
```

Refresh token is an **httpOnly** cookie on `/auth/*` (`credentials: "include"`). Call `POST /auth/refresh` on boot (`bootstrapSession`). Access token is never written to localStorage.

### Role homes (guards)

| Role | Home | Login |
| --- | --- | --- |
| `subscriber` | `/app` | `/auth/login` → OTP |
| `staff` | `/admin` | `/auth/staff` (workspace slug + email + password) |
| `platform_owner` | `/platform` | `/auth/platform` |

Wrong-role visits redirect to that principal's home — never dump staff into `/app`.

### Tenant headers

Unauthenticated calls (OTP, public branding) send `X-Tenant-Slug` and/or `X-Tenant-Host` (browser hostname for custom domains). Resolution: active custom domain → subdomain of `TENANT_BASE_DOMAIN` → slug header. Once signed in, **JWT `tid` is authoritative**.

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/public/tenant-branding` | Branding by host / slug (alias: `/public/tenant`) |
| GET/POST/DELETE | `/tenant/domains` | ISP custom domains (`settings.app`) |
| POST | `/tenant/domains/:id/verify` | DNS CNAME check → `active` |

## Auth

| Method | Path | Notes |
| --- | --- | --- |
| POST | `/auth/otp/request` | `{ identifier }` → SMS OTP |
| POST | `/auth/otp/verify` | `{ identifier, code }` → Session |
| POST | `/auth/staff/login` | `{ email, password, tenantSlug? }` |
| POST | `/auth/platform/login` | `{ email, password }` |
| POST | `/auth/refresh` | cookie only |
| POST | `/auth/logout` | revokes refresh family |
| POST | `/onboarding/signup` | ISP trial + Super Admin + 5 roles |

## Payments (subscriber / staff)

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/me/payment-instructions` | Tenant Paybill/Till + ISP bank accounts (no NetPort pooled account) |
| POST | `/payments/initiate` | `{ idempotencyKey, planId?, invoiceId?, amount?, phone?, voucherCode? }` |
| GET | `/payments/:id` | Poll until status leaves `pending`/`processing` |
| POST | `/me/payments/claim` | Manual M-Pesa code / bank ref → `pending_approval` |

Providers: **`mpesa` | `bank` | `manual` only**. Partial pay → customer credit (no extend). Full invoice → extend. Overpay → credit.

## M-Pesa webhooks (public)

Paths avoid forbidden Daraja words (`mpesa`, `safaricom`, `query`, …):

- `POST /webhooks/lnm/stk/:token`
- `POST /webhooks/lnm/c2b/:token/validate`
- `POST /webhooks/lnm/c2b/:token/confirm`

STK matched by `CheckoutRequestID`. Paybill C2B by `AccountReference` / BillRef. Till Buy Goods → suspense queue.

## Tax invoices

`/tax` (staff, `tax.view` / `tax.manage`), `/me/tax` (customer) and `/platform/tax` (NetPort). Until NetPort opens them for an ISP, `/tax` answers 404 and `/me/tax` answers `{ available: false }`.

## Errors

`{ statusCode, error, message, details?, requestId? }` with stable `error` codes (`MISSING_PERMISSION`, `EMAIL_NOT_VERIFIED`, `TENANT_NOT_FOUND`, …).

Full route table: [`docs/_routes.md`](./_routes.md).
