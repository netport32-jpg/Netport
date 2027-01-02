import { RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { DiscoveryModule, DiscoveryService, MetadataScanner, Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { AppModule } from '../src/app.module';
import { payOnlyMay } from '../src/auth/pay-only.rules';
import { IS_PUBLIC, PERMISSIONS, PRINCIPALS } from '../src/common/decorators';

/** Deliberately public endpoints. Anything else marked @Public must be added here on purpose. */
const PUBLIC_ROUTES = new Set([
  // Captive portal: scoped by router id / session token, throttled per IP (src/hotspot).
  'GET /portal/:nasId/config',
  'POST /portal/:nasId/purchase',
  'POST /portal/session/status',
  'POST /portal/session/remove-device',
  'POST /portal/:nasId/claim',
  'POST /portal/:nasId/claim/verify',
  'POST /portal/:nasId/connect',
  'POST /portal/:nasId/voucher',
  'POST /auth/reseller/login',
  'GET /health',
  'GET /ready',
  // Confirms one open alert; the random token in the emailed link is the key (src/alerts).
  'GET /alerts/:token',
  'POST /alerts/:token',
  'GET /public/tenant',
  'GET /public/plans',
  'GET /onboarding/slug-availability',
  'POST /onboarding/signup',
  'POST /auth/otp/request',
  'POST /auth/otp/verify',
  'POST /auth/staff/login',
  'POST /auth/platform/login',
  // Steps after a correct password: a single-use, attempt-limited challenge token is the key (§7.3).
  'POST /auth/login/workspace',
  'POST /auth/login/mfa',
  'POST /auth/login/mfa/passkey-options',
  'POST /auth/login/enroll/totp',
  'POST /auth/login/enroll/totp/confirm',
  'POST /auth/login/enroll/passkey/options',
  'POST /auth/login/enroll/passkey',
  // Continue with Google (src/auth/google): one-time codes tied to the page and browser that started. 'go' and 'callback' are opened by the browser itself.
  'GET /auth/google/config',
  'POST /auth/google/start',
  'GET /auth/google/go',
  'GET /auth/google/callback',
  'POST /auth/google/finish',
  'POST /auth/refresh',
  'POST /auth/logout',
  'GET /auth/invites/:token',
  'POST /auth/invites/accept',
  'POST /auth/password/forgot',
  'POST /auth/password/reset',
  'POST /auth/email/verify',
  'POST /auth/email/resend',
  'POST /webhooks/lnm/stk/:token',
  'POST /webhooks/lnm/c2b/:token/validate',
  'POST /webhooks/lnm/c2b/:token/confirm',
  'GET /public/referrals/:code',
  'POST /public/referrals/attribute',
  // Asking to be connected (throttled), and one request by the random token in its link (src/connections).
  'GET /public/connect',
  'POST /public/connect',
  'GET /public/connect/:token',
  'POST /public/connect/:token/pay',
  'POST /public/connect/:token/checkout',
  'POST /public/connect/:token/login-link',
  // Subscriber password auth (tenant resolved from host; rate-limited, anti-enumeration).
  'POST /auth/subscriber/login',
  'POST /auth/subscriber/forgot-password',
  'POST /auth/subscriber/reset-password',
  'POST /auth/subscriber/set-password',
  'GET /auth/captcha',
  // White-label assets: public branding only, no secrets.
  'GET /public/tenant-branding',
  'GET /public/embed/:slug/config',
  'GET /public/embed/:file',
  'GET /public/manifest/:file',
  'GET /public/uploads/tenants/:tenantId/:file',
  // SaaS-fee STK callback (token-in-path, like tenant callbacks).
  'POST /webhooks/lnm/platform/stk/:token',
  // Router agent endpoints: one-time onboarding token / per-router agent token, throttled.
  'GET /r/:file',
  'POST /r/register',
  'POST /r/heartbeat',
  'GET /r/portal/:nasId/login.html',
  // Survival list: per-router agent token, throttled (§4.1).
  'GET /r/agent/grace.rsc',
  // Status pages: confirmed incidents and our own notices only; the ISP page is opt-in (§8.2).
  'GET /public/status',
  'GET /public/status/platform',
  // Paystack events: authenticated by HMAC signature per ISP account.
  'POST /webhooks/paystack/:token',
  // NetPort's own Paystack checkout: signed with the platform secret key, re-verified with Paystack.
  'POST /webhooks/paystack-platform',
  // SMS replies and delivery reports: unguessable per-gateway token (hash-looked-up), throttled (src/messaging/gateways).
  'POST /webhooks/sms/platform/:token',
  'POST /webhooks/sms/platform/:token/dlr',
  'POST /webhooks/sms/:token/inbound',
  'GET /webhooks/sms/:token/inbound',
  'POST /webhooks/sms/:token/dlr',
  'GET /webhooks/sms/:token/dlr',
      'GET /r/d/:file',
      'POST /r/discovery/part/:part/:size',
      'POST /r/discovery/finish/:parts/:size',
  // WhatsApp Cloud API: GET is Meta's verify-token handshake, POST is signed with the app secret (src/assistant).
  'GET /webhooks/whatsapp',
  'POST /webhooks/whatsapp',
  // Bounce and spam reports from Resend: signed with the webhook secret, refused without one (src/messaging).
  'POST /webhooks/resend',
  // Only makes us ask the tax provider sooner; nothing in the message is believed.
  'POST /webhooks/tax/:token',
  // Android app (src/twa): build manifest and app-link proof. Branding and certificate fingerprints only, no secrets.
  'GET /public/twa/:file',
  'GET /.well-known/assetlinks.json',
  'POST /webhooks/whatsapp/d360/:token', // per-connection secret address (360dialog doesn't sign)
  'POST /webhooks/whatsapp/twilio/:token', // secret address and Twilio signature
  // Public API: ApiKeyGuard on the whole controller, then per-key scopes and limits (src/developer).
  'GET /v1/me',
  'GET /v1/customers',
  'POST /v1/customers',
  'GET /v1/customers/:id',
  'PATCH /v1/customers/:id',
  'GET /v1/plans',
  'GET /v1/payments',
  'POST /v1/payments',
  'GET /v1/invoices',
  'GET /v1/tickets',
  'POST /v1/tickets',
  // Other payment gateways: only ask the provider again; webhooks use a secret address (src/payments/gateways).
  'POST /public/checkout/:id/verify',
  'POST /webhooks/gateways/:token',
  'GET /webhooks/gateways/:token',
  // Public text and the browser push public key.
  'GET /public/legal',
  'GET /me/notifications/push-key',
  // NetPort's own prices for the website.
  'GET /public/pricing',
  // Hub-only (FreeRADIUS rlm_rest), authenticated by HUB_API_TOKEN.
  'GET /radius/client',
  'GET /radius/peers',
  'POST /radius/authorize',
  'POST /radius/accounting',
  'POST /radius/accounting/batch',
]);

/** All that a customer suspended for not paying can use. A new customer route is closed to them unless it is added here on purpose. */
const PAY_ONLY_ROUTES = [
  'DELETE /auth/sessions/:id',
  'GET /auth/me',
  'GET /auth/sessions',
  'GET /me',
  'GET /me/assistant',
  'GET /me/credit',
  'GET /me/invoices',
  'GET /me/payment-instructions',
  'GET /me/payments',
  'GET /me/payments/:id/receipt.pdf',
  'GET /me/payments/:id/steps',
  'GET /me/plan-change/quote',
  'GET /me/subscription',
  'GET /me/tickets',
  'GET /payments/:id',
  'GET /plans',
  'GET /tenant/branding',
  'GET /tickets/:id',
  'GET /tickets/categories',
  'POST /auth/password/change',
  'POST /auth/sessions/revoke-others',
  'POST /me/assistant/messages',
  'POST /me/payments/claim',
  'POST /me/vouchers/quote',
  'POST /payments/:id/dev-simulate',
  'POST /payments/checkout',
  'POST /payments/initiate',
  'POST /tickets',
  'POST /tickets/:id/comments',
];

describe('Route policies', () => {
  const routes: { route: string; policy: 'public' | 'principals' | 'permissions' | 'none'; customers: boolean }[] = [];

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule, DiscoveryModule] }).compile();
    const discovery = moduleRef.get(DiscoveryService);
    const reflector = moduleRef.get(Reflector);
    const scanner = moduleRef.get(MetadataScanner);

    for (const wrapper of discovery.getControllers()) {
      const cls = wrapper.metatype as (new (...args: unknown[]) => unknown) | undefined;
      if (!cls || !wrapper.instance) continue;
      const base = String(Reflect.getMetadata(PATH_METADATA, cls) ?? '').replace(/^\/|\/$/g, '');
      const proto = Object.getPrototypeOf(wrapper.instance) as object;
      for (const name of scanner.getAllMethodNames(proto)) {
        const handler = (proto as Record<string, unknown>)[name] as object;
        const path = Reflect.getMetadata(PATH_METADATA, handler) as string | undefined;
        if (path === undefined) continue;
        const method = RequestMethod[Reflect.getMetadata(METHOD_METADATA, handler) as number];
        const full = '/' + [base, String(path).replace(/^\/|\/$/g, '')].filter(Boolean).join('/');
        const targets = [handler, cls] as [object, object];
        const policy = reflector.getAllAndOverride<boolean>(IS_PUBLIC, targets as never)
          ? 'public'
          : reflector.getAllAndOverride<string[]>(PERMISSIONS, targets as never)?.length
            ? 'permissions'
            : reflector.getAllAndOverride<string[]>(PRINCIPALS, targets as never)?.length
              ? 'principals'
              : 'none';
        const customers = policy !== 'public' && !!reflector.getAllAndOverride<string[]>(PRINCIPALS, targets as never)?.includes('subscriber');
        routes.push({ route: `${method} ${full}`, policy, customers });
      }
    }
    await moduleRef.close();
  });

  it('a customer suspended for not paying reaches only the listed routes', () => {
    const mine = routes.filter((r) => r.customers).map((r) => r.route);
    expect(mine.length).toBeGreaterThan(50);
    const open = mine.filter((r) => {
      const [method, path] = r.split(' ');
      return payOnlyMay(method, path.replace(/:\w+/g, '00000000-0000-4000-8000-000000000000'));
    });
    expect(open.sort()).toEqual(PAY_ONLY_ROUTES);
  });

  it('every route declares an access policy, and public routes are allow-listed', () => {
    expect(routes.length).toBeGreaterThan(100);
    expect(routes.filter((r) => r.policy === 'none').map((r) => r.route)).toEqual([]);
    expect(routes.filter((r) => r.policy === 'public' && !PUBLIC_ROUTES.has(r.route)).map((r) => r.route)).toEqual([]);
  });
});
