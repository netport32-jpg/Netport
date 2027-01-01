import 'dotenv/config';
import { z } from 'zod';
import { isStagingName, stagingProblems } from './staging';

const bool = (def: boolean) =>
  z
    .enum(['true', 'false', '1', '0', 'yes', 'no'])
    .optional()
    .transform((v) => (v === undefined ? def : ['true', '1', 'yes'].includes(v)));

const csv = z
  .string()
  .optional()
  .transform((v) =>
    (v ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  );

/** For new optional settings: a line left empty in the dashboard counts as not set and never stops a start. */
const optional = z
  .string()
  .optional()
  .transform((v) => v?.trim() || undefined);

const schema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    /** `staging` turns on the blocks in config/staging*.ts. Anything else, or nothing, is a normal server. */
    APP_ENV: optional,
    /** One-way fingerprints of the live settings (`node dist/cli/staging.js fingerprint` on the live service). */
    STAGING_LIVE_FINGERPRINTS: optional,
    /** The only phone numbers and email addresses staging may send to. Empty = nobody. */
    STAGING_ALLOWED_RECIPIENTS: csv,
    /** Extra servers staging may connect to, on top of its own database, Redis, mail server and the payment sandboxes. */
    STAGING_ALLOWED_HOSTS: csv,
    PORT: z.coerce.number().int().default(3000),
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
    TRUST_PROXY: z.coerce.number().int().min(0).default(1),

    DATABASE_URL: z.string().min(1),
    MIGRATION_DATABASE_URL: z.string().optional(),
    DATABASE_SSL: bool(false),
    DATABASE_POOL_MAX: z.coerce.number().int().default(10),
    /** Size of the database plan in GB, for the storage alert. Unset or 0 = not watched. */
    DATABASE_STORAGE_GB: z.coerce.number().min(0).optional(),
    /** Longest one query may run for a request. Scheduled clean-ups use their own, longer limit. */
    DATABASE_STATEMENT_TIMEOUT_MS: z.coerce.number().int().min(1_000).default(15_000),

    /** Public (signed-out) requests a minute per route from one IP address; whole ISPs share one. */
    THROTTLE_PUBLIC_PER_MINUTE: z.coerce.number().int().min(60).default(600),
    /** All requests a minute from one IP address. */
    THROTTLE_ADDRESS_PER_MINUTE: z.coerce.number().int().min(300).default(6_000),

    REDIS_URL: z.string().optional(),
    RUN_WORKERS_IN_WEB: bool(false),

    PUBLIC_APP_URL: z.string().url(),
    API_PUBLIC_URL: z.string().url(),
    TENANT_BASE_DOMAIN: z.string().default('localhost'),
    /** CNAME target for ISP custom domains (Vercel default). Documented in admin Domains UI. */
    CUSTOM_DOMAIN_CNAME_TARGET: z.string().default('cname.vercel-dns.com'),
    /**
     * Optional: automate Vercel Domains API attach (+ TLS) after CNAME verify.
     * When unset, admin UI shows manual Vercel steps + “TLS automation not configured”.
     */
    VERCEL_TOKEN: z.string().optional(),
    VERCEL_PROJECT_ID: z.string().optional(),
    /** Team scope for Vercel API (team_…). Required when the project belongs to a team. */
    VERCEL_TEAM_ID: z.string().optional(),
    CORS_ORIGINS: csv,
    CORS_ALLOW_TENANT_SUBDOMAINS: bool(true),
    /** Allow SPA origins on verified custom_domains hostnames (https only in production). */
    CORS_ALLOW_CUSTOM_DOMAINS: bool(true),

    JWT_ACCESS_SECRET: z.string().min(32),
    JWT_ACCESS_TTL_SECONDS: z.coerce.number().int().min(60).max(3600).default(900),
    REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().min(1).max(90).default(30),
    COOKIE_DOMAIN: z.string().optional(),
    COOKIE_SECURE: bool(true),
    COOKIE_SAMESITE: z.enum(['lax', 'strict', 'none']).default('lax'),

    /** Continue with Google for ISP staff (docs/GOOGLE_SIGN_IN.md). Both unset = off, and the button is hidden. */
    GOOGLE_CLIENT_ID: optional.refine((v) => !v || /^[\w-]+\.apps\.googleusercontent\.com$/.test(v), 'copy the whole client ID, it ends with .apps.googleusercontent.com'),
    GOOGLE_CLIENT_SECRET: optional,

    TOKEN_HASH_SECRET: z.string().min(32),
    DATA_ENCRYPTION_KEY: z.string().min(1),
    DATA_ENCRYPTION_KEY_PREVIOUS: z.string().optional(),

    OTP_TTL_SECONDS: z.coerce.number().int().default(300),
    OTP_MAX_ATTEMPTS: z.coerce.number().int().default(5),
    OTP_RESEND_COOLDOWN_SECONDS: z.coerce.number().int().default(45),
    OTP_MAX_SENDS_PER_HOUR: z.coerce.number().int().default(5),

    SMS_PROVIDER: z.enum(['africastalking', 'console']).default('console'),
    AT_USERNAME: z.string().optional(),
    AT_API_KEY: z.string().optional(),
    AT_SENDER_ID: z.string().optional(),
    /**
     * Let ISP SMS connectors reach http:// and private addresses. Local testing only:
     * refused in production (SSRF guard, MASTER_PLAN §18).
     */
    OUTBOUND_ALLOW_PRIVATE: bool(false),
    /** Secret in the platform Africa's Talking inbound URL (/webhooks/sms/platform/<token>). Unset = route disabled. */
    SMS_INBOUND_TOKEN: z.string().min(32, 'SMS_INBOUND_TOKEN must be at least 32 characters').optional(),
    AT_SANDBOX: bool(false),

    /** smtp = any mail server (Resend's too); resend = Resend's HTTP API, which also ties bounces to the right ISP. */
    EMAIL_PROVIDER: z.enum(['smtp', 'resend', 'console']).default('console'),
    RESEND_API_KEY: optional,
    /** Signing secret of the Resend webhook (whsec_...). Unset = POST /webhooks/resend refuses everything. */
    RESEND_WEBHOOK_SECRET: optional.refine((v) => !v || /^whsec_[A-Za-z0-9+/]{16,}={0,2}$/.test(v), 'copy the whole signing secret, it starts with whsec_'),
    /** Where answers to no-reply mail go when the ISP has no address of its own. Unset = to EMAIL_FROM, as before. */
    EMAIL_REPLY_TO: optional.refine((v) => !v || /^[^\s@<>,]+@[^\s@<>,]+\.[^\s@<>,]+$/.test(v), 'one plain email address'),
    /** What the provider's plan allows (Resend free: 100 a day, 3000 a month). 0 = not counted. messaging/email-guard.service.ts */
    EMAIL_DAILY_LIMIT: z.coerce.number().int().min(0).default(0),
    EMAIL_MONTHLY_LIMIT: z.coerce.number().int().min(0).default(0),
    SMTP_HOST: z.string().optional(),
    SMTP_PORT: z.coerce.number().int().default(587),
    SMTP_SECURE: bool(false),
    SMTP_USER: z.string().optional(),
    SMTP_PASS: z.string().optional(),
    EMAIL_FROM: z.string().default('NetPort <no-reply@netport.local>'),

    MPESA_ENV: z.enum(['sandbox', 'production']).default('sandbox'),
    MPESA_DRIVER: z.enum(['daraja', 'mock']).default('daraja'),
    /** Paystack rail (ISP-owned Paystack accounts). */
    /** Web Push (phone notifications). Generate once with `npx web-push generate-vapid-keys`. */
    VAPID_PUBLIC_KEY: z.string().optional(),
    VAPID_PRIVATE_KEY: z.string().optional(),
    VAPID_SUBJECT: z.string().default('mailto:support@netport.app'),
    PAYSTACK_DRIVER: z.enum(['http', 'mock']).default('http'),
    PAYSTACK_API_URL: z.string().url().default('https://api.paystack.co'),
    /** Paystack needs an email per charge; customers without one get <account>.<isp>@<this domain>. */
    PAYSTACK_PLACEHOLDER_EMAIL_DOMAIN: z
      .string()
      .regex(/^[a-z0-9.-]+\.[a-z]{2,}$/i)
      .default('pay.netport.co.ke'),
    MPESA_PLATFORM_CONSUMER_KEY: z.string().optional(),
    MPESA_PLATFORM_CONSUMER_SECRET: z.string().optional(),
    MPESA_CALLBACK_IP_ALLOWLIST: csv,
    MPESA_HTTP_TIMEOUT_MS: z.coerce.number().int().default(20000),

    ROUTER_HTTP_TIMEOUT_MS: z.coerce.number().int().default(10000),
    ROUTER_TLS_REJECT_UNAUTHORIZED: bool(true),
    /** MikroTik's public release feed (NEWESTa7.<channel>, <version>/CHANGELOG). Overridden only in tests. */
    ROUTEROS_RELEASES_URL: z.url().default('https://upgrade.mikrotik.com/routeros'),
    /** How long a router may take to come back on the new version before the rollout halts. */
    ROUTER_UPDATE_TIMEOUT_MIN: z.coerce.number().int().min(5).max(120).default(15),
    /**
     * Authenticated router-gateway on the VPN hub VPS (Render cannot host WireGuard/TUN).
     * When set, MikroTik REST calls go through this relay instead of dialing CPE/NAS directly.
     */
    VPN_RELAY_URL: z
      .string()
      .optional()
      .transform((v) => {
        const s = (v ?? '').trim();
        return s.length ? s : undefined;
      })
      .pipe(z.string().url().optional()),
    VPN_RELAY_TOKEN: z.string().optional(),
    /** Tunnel address space shared by all hubs; each router gets one /32 from it. */
    ROUTER_TUNNEL_CIDR: z.string().default('10.64.0.0/16'),
    /**
     * WireGuard hubs routers dial, as JSON: [{"name","host","port","publicKey","tunnelIp","controlUrl"?}].
     * `controlUrl` = HTTPS address of that hub's control service; without it only VPN_RELAY_URL is used.
     * Empty = router onboarding is disabled (the wizard says so instead of failing later).
     */
    ROUTER_HUBS: z
      .string()
      .optional()
      .transform((v, ctx) => {
        if (!v?.trim()) return [];
        try {
          return JSON.parse(v) as unknown;
        } catch {
          ctx.addIssue({ code: 'custom', message: 'ROUTER_HUBS must be JSON' });
          return z.NEVER;
        }
      })
      .pipe(
        z.array(
          z
            .object({
              name: z.string().min(1).max(32),
              host: z.string().min(3).max(253),
              port: z.coerce.number().int().min(1).max(65535).default(51820),
              publicKey: z.string().regex(/^[A-Za-z0-9+/]{42,43}=?$/, 'WireGuard public key (base64)'),
              tunnelIp: z.string().regex(/^\d{1,3}(\.\d{1,3}){3}$/),
              controlUrl: z.url().optional(),
            })
            .strict(),
        ),
      ),
    /** Bearer token the hubs (FreeRADIUS rlm_rest) use to call /radius/*. Unset = RADIUS API disabled. */
    HUB_API_TOKEN: z.string().min(32, 'HUB_API_TOKEN must be at least 32 characters').optional(),
    ROUTER_ONBOARDING_TTL_MINUTES: z.coerce.number().int().min(5).max(24 * 60).default(30),
    /** A router counts as online if a heartbeat arrived within this window. */
    ROUTER_HEARTBEAT_STALE_SECONDS: z.coerce.number().int().min(60).default(180),
    ROUTER_HEARTBEAT_RETENTION_DAYS: z.coerce.number().int().min(1).default(30),
    /** Origin of the hosted captive portal / pay page (defaults to PUBLIC_APP_URL). */
    PORTAL_PUBLIC_URL: z.string().url().optional(),
    GENIEACS_URL: z.string().optional(),
    GENIEACS_USERNAME: z.string().optional(),
    GENIEACS_PASSWORD: z.string().optional(),

    SIGNUP_ENABLED: bool(true),
    TRIAL_DAYS: z.coerce.number().int().min(1).default(14),
    /**
     * Automatic erasing of closed ISPs (unpaid, or deleted by the owner). Off: nothing is erased and
     * no message promises a date. ISPs already past their date go on the first run after this is
     * turned on, without a new warning, so give each of them a new date first.
     */
    TENANT_ERASURE_ENABLED: bool(false),
    /** Active subscribers a free trial may have. Unset = no limit (the public promise on the website). */
    TRIAL_SUBSCRIBER_CAP: z.coerce.number().int().min(1).optional(),

    /**
     * Robot check (Cloudflare Turnstile) on sign-in, sign-up, login codes and new requests.
     * `none` = off. `turnstile` requires CAPTCHA_SECRET and CAPTCHA_SITE_KEY.
     */
    CAPTCHA_PROVIDER: z.enum(['none', 'turnstile']).default('none'),
    CAPTCHA_SECRET: z.string().optional(),
    CAPTCHA_SITE_KEY: z.string().optional(),
    /** ISPs' own addresses that were also added to the widget at Cloudflare, comma-separated. NetPort's own are known. */
    CAPTCHA_HOSTS: csv,
    /** Refuse new passwords found in known leaks (Have I Been Pwned; only 5 characters of a hash are sent). */
    PASSWORD_LEAK_CHECK: bool(true),

    /**
     * Outbound ops/security alerts + SMS-credit low notices (platform SMTP).
     * Comma-separated. Empty = log-only / fall back to tenant owner email where applicable.
     */
    ALERT_EMAIL_TO: csv,
    /** Optional E.164 phone for critical SMS pages (uses platform SMS provider). */
    ALERT_SMS_TO: z.string().optional(),
    /** Told about an urgent alert that the first person has not confirmed in time. */
    ALERT_SECOND_EMAIL_TO: csv,
    ALERT_SECOND_SMS_TO: optional,
    /** 0 = tell both at once. */
    ALERT_ESCALATE_AFTER_MINUTES: z.coerce.number().int().min(0).default(15),
    ALERT_SECURITY_BURST_THRESHOLD: z.coerce.number().int().min(1).default(20),
    ALERT_SECURITY_BURST_WINDOW_SECONDS: z.coerce.number().int().min(10).default(300),
    ALERT_STK_FAILURE_THRESHOLD: z.coerce.number().int().min(1).default(10),
    ALERT_STK_FAILURE_WINDOW_SECONDS: z.coerce.number().int().min(10).default(600),
    /** A fault without a clear end counts as over after this long without a new case. */
    ALERT_COOLDOWN_SECONDS: z.coerce.number().int().min(60).default(3600),
    /**
     * Where to send error reports (alerts/error-report.ts). Unset = off, nothing leaves the server.
     * A report holds only the kind of error, its place in the code, the ISP's id and the request id.
     */
    ERROR_REPORT_URL: optional,

    /**
     * Support assistant (MASTER_PLAN §9.3, §19.2). Managed AI uses the platform's Anthropic
     * credentials (ANTHROPIC_API_KEY, read by the SDK); ISPs on "bring your own key" use theirs.
     * `mock` answers from a scripted provider and is refused in production.
     */
    ASSISTANT_DRIVER: z.enum(['anthropic', 'mock']).default('anthropic'),
    ASSISTANT_STANDARD_MODEL: z.string().default('claude-haiku-5-5'),
    ASSISTANT_ADVANCED_MODEL: z.string().default('claude-opus-5-5'),
    /** Credits are KES cents: provider cost (USD) × this rate × markup. */
    ASSISTANT_KES_PER_USD: z.coerce.number().positive().default(130),
    /** What Africa's Talking (the last-resort SMS provider) charges NetPort per segment, KES. */
    PLATFORM_SMS_FALLBACK_COST_KES: z.coerce.number().min(0).max(10).default(0.8),
    ASSISTANT_MARKUP: z.coerce.number().min(1).max(5).default(1.5),
    ASSISTANT_HTTP_TIMEOUT_MS: z.coerce.number().int().min(5000).default(60000),

    /** Raw RADIUS sessions kept this long, then rolled into monthly totals (§20). */
    USAGE_SESSION_RETENTION_MONTHS: z.coerce.number().int().min(3).max(60).default(12),

    /** Meta Tech Provider app for WhatsApp Embedded Signup + Cloud API (§19.1). */
    META_APP_ID: z.string().regex(/^\d+$/).optional(),
    META_APP_SECRET: z.string().min(16).optional(),
    /** Facebook Login for Business configuration ID of the Embedded Signup flow. */
    META_ES_CONFIG_ID: z.string().regex(/^\d+$/).optional(),
    META_WEBHOOK_VERIFY_TOKEN: z.string().min(16).optional(),
    META_GRAPH_URL: z.url().default('https://graph.facebook.com'),
    META_GRAPH_VERSION: z.string().regex(/^v\d+\.\d+$/).default('v26.0'),

    /** Local logo/uploads directory (dev). Ignored when S3_BUCKET is set. */
    UPLOAD_DIR: z.string().optional(),
    /** Optional S3-compatible object storage for logos / DB dumps. */
    S3_BUCKET: z.string().optional(),
    S3_REGION: z.string().optional(),
    S3_ENDPOINT: z.string().optional(),
    S3_ACCESS_KEY_ID: z.string().optional(),
    S3_SECRET_ACCESS_KEY: z.string().optional(),
    /** CDN / public base for S3 objects (e.g. https://cdn.example.com). */
    S3_PUBLIC_BASE_URL: z.string().url().optional(),
  })
  .superRefine((env, ctx) => {
    const issue = (path: string, message: string) =>
      ctx.addIssue({ code: 'custom', path: [path], message });
    const key = Buffer.from(env.DATA_ENCRYPTION_KEY, 'base64');
    if (key.length !== 32) issue('DATA_ENCRYPTION_KEY', 'must be 32 bytes, base64-encoded');
    if (env.NODE_ENV !== 'test' && !env.REDIS_URL) issue('REDIS_URL', 'required outside tests');
    if (env.NODE_ENV === 'production') {
      // Staging runs like production but may use practice providers: they cannot reach anybody.
      const practice = isStagingName(env.APP_ENV);
      if (env.SMS_PROVIDER === 'console' && !practice) issue('SMS_PROVIDER', 'console SMS is not allowed in production');
      if (env.OUTBOUND_ALLOW_PRIVATE) issue('OUTBOUND_ALLOW_PRIVATE', 'must be false in production');
      if (env.EMAIL_PROVIDER === 'console' && !practice) issue('EMAIL_PROVIDER', 'console email is not allowed in production');
      if (env.MPESA_DRIVER === 'mock' && !practice) issue('MPESA_DRIVER', 'mock M-Pesa is not allowed in production');
      if (env.PAYSTACK_DRIVER === 'mock' && !practice) issue('PAYSTACK_DRIVER', 'mock Paystack is not allowed in production');
      if (env.ASSISTANT_DRIVER === 'mock' && !practice) issue('ASSISTANT_DRIVER', 'the mock assistant is not allowed in production');
      for (const k of ['JWT_ACCESS_SECRET', 'TOKEN_HASH_SECRET'] as const) {
        if (env[k].startsWith('change-me')) issue(k, 'still the example value: generate a new one');
      }
      if (env.JWT_ACCESS_SECRET === env.TOKEN_HASH_SECRET) issue('TOKEN_HASH_SECRET', 'must differ from JWT_ACCESS_SECRET');
      if (!env.COOKIE_SECURE) issue('COOKIE_SECURE', 'must be true in production');
      if (env.CORS_ORIGINS.length === 0) issue('CORS_ORIGINS', 'required in production');
    }
    if (env.SMS_PROVIDER === 'africastalking' && (!env.AT_USERNAME || !env.AT_API_KEY)) {
      issue('AT_API_KEY', 'AT_USERNAME and AT_API_KEY are required for africastalking');
    }
    if (env.EMAIL_PROVIDER === 'smtp' && !env.SMTP_HOST) issue('SMTP_HOST', 'required for smtp');
    if (env.EMAIL_PROVIDER === 'resend' && !env.RESEND_API_KEY) issue('RESEND_API_KEY', 'required for resend');
    if (env.META_APP_ID && (!env.META_APP_SECRET || !env.META_ES_CONFIG_ID || !env.META_WEBHOOK_VERIFY_TOKEN)) {
      issue('META_APP_SECRET', 'META_APP_SECRET, META_ES_CONFIG_ID and META_WEBHOOK_VERIFY_TOKEN are required with META_APP_ID');
    }
    if (!env.GOOGLE_CLIENT_ID !== !env.GOOGLE_CLIENT_SECRET) {
      issue(env.GOOGLE_CLIENT_ID ? 'GOOGLE_CLIENT_SECRET' : 'GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET go together: set both, or neither');
    }
    if (env.COOKIE_SAMESITE === 'none' && !env.COOKIE_SECURE) {
      issue('COOKIE_SAMESITE', 'SameSite=None requires COOKIE_SECURE=true');
    }
    if (env.CAPTCHA_PROVIDER === 'turnstile' && !env.CAPTCHA_SECRET) {
      issue('CAPTCHA_SECRET', 'required when CAPTCHA_PROVIDER=turnstile');
    }
    if (env.CAPTCHA_PROVIDER === 'turnstile' && !env.CAPTCHA_SITE_KEY) {
      issue('CAPTCHA_SITE_KEY', 'required when CAPTCHA_PROVIDER=turnstile: without it the page cannot show the check');
    }
  });

/** Exported for `npm run preflight`, which reports every problem instead of exiting on the first load. */
export const envSchema = schema;

export type Env = z.infer<typeof schema>;

function load(): Env {
  const parsed = schema.safeParse(process.env);
  if (!parsed.success) {
    const lines = parsed.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`);
     
    console.error(`Invalid environment configuration:\n${lines.join('\n')}`);
    process.exit(1);
  }
  const problems = isStagingName(parsed.data.APP_ENV) ? stagingProblems(process.env) : [];
  if (problems.length) {
    console.error(`This staging copy may not start:\n${problems.map((p) => `  - ${p}`).join('\n')}`);
    process.exit(1);
  }
  return parsed.data;
}

export const env: Env = load();

export const isProd = env.NODE_ENV === 'production';
export const isTest = env.NODE_ENV === 'test';
export const isStaging = isStagingName(env.APP_ENV);

export const DARAJA_BASE_URL =
  env.MPESA_ENV === 'production' ? 'https://api.safaricom.co.ke' : 'https://sandbox.safaricom.co.ke';
