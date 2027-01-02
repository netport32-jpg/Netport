import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PERMISSION_CODES, PRESET_ROLES, SETTINGS_PARTS, withImpliedPermissions } from '../src/common/permissions';
import { auth, createTestContext, inviteStaff, setupTenant, stepUp, type TenantFixture, type TestContext } from './helpers';

/* eslint-disable @typescript-eslint/no-require-imports */
// The console's own lists, not a copy of them: a button that moves to another permission moves here too.
const WEB = join(__dirname, '../../src');
jest.mock('lucide-react', () => new Proxy({}, { get: () => () => null }), { virtual: true });
jest.mock('@/lib/rbac', () => jest.requireActual('../../src/lib/rbac'), { virtual: true });
jest.mock('@/lib/incidents-api', () => ({ SEE_INCIDENTS: ['network.view', 'network.incidents', 'tickets.view'] }), { virtual: true });
jest.mock('@/lib/operations-api', () => ({ SEE_COMPENSATION: ['compensation.manage', 'compensation.approve'], SEE_JOBS: ['jobs.view', 'jobs.work', 'jobs.manage'] }), { virtual: true });
type Perm = string | string[] | undefined;
const web = require('../../src/lib/rbac') as { PERMISSIONS: { code: string }[]; PRESET_ROLES: { slug: string; permissions: string[] }[]; IMPLIED_PERMISSIONS: Record<string, string[]> };
const { ALL_NAV_LINKS } = require('../../src/components/admin/admin-nav') as { ALL_NAV_LINKS: { to: string; label: string; perm: Perm }[] };

const ID = '00000000-0000-4000-8000-000000000000';

/** What each page of the menu asks the server first. */
const PAGE: Record<string, string> = {
  '/admin': '/dashboard/today',
  '/admin/queue': '/search?q=test',
  '/admin/customers': '/customers',
  '/admin/requests': '/connection-requests',
  '/admin/customers/changes': '/customer-changes',
  '/admin/approvals': '/approvals',
  '/admin/customers/import': '/imports',
  '/admin/finance': '/payments/collections',
  '/admin/payments': '/payments',
  '/admin/invoices': '/finance/documents',
  '/admin/expenses': '/finance/expenses',
  '/admin/tax': '/tax',
  '/admin/plans': '/plans',
  '/admin/compensation': '/compensation',
  '/admin/tickets': '/tickets',
  '/admin/incidents': '/incidents',
  '/admin/jobs': '/jobs',
  '/admin/feedback': '/feedback/responses',
  '/admin/routers': '/network/routers',
  '/admin/devices': '/network/nas',
  '/admin/network-map': '/network/map',
  '/admin/ip-addresses': '/ip-pools',
  '/admin/equipment': '/network/equipment',
  '/admin/router-updates': '/network/updates',
  '/admin/wifi-vouchers': '/access-vouchers/batches',
  '/admin/resellers': '/resellers',
  '/admin/resellers/sales': '/resellers/report',
  '/admin/portal': '/portal-themes',
  '/admin/inbox': '/inbox',
  '/admin/broadcasts': '/broadcasts',
  '/admin/messages': '/messaging/delivery-logs',
  '/admin/templates': '/message-templates',
  '/admin/campaigns': '/campaigns',
  '/admin/vouchers': '/vouchers',
  '/admin/referrals': '/referrals',
  '/admin/analytics': '/analytics/business',
  '/admin/analytics/team': '/analytics/team',
  '/admin/compliance': '/compliance/report',
  '/admin/staff': '/staff',
  '/admin/roles': '/permissions',
  '/admin/audit': '/audit',
  '/admin/settings': '/tenant/config',
  '/admin/assistant': '/assistant/knowledge',
  '/admin/developers': '/developers/keys',
  '/admin/billing': '/saas-billing',
  '/admin/billing/sms': '/messaging/credits',
  '/admin/feedback-to-netport': '/netport-feedback',
};
/** The package list is open to all staff on purpose (pickers need it); guides have no server part; data & recovery is checked by its buttons. */
const NO_GUARD = new Set(['/admin/plans', '/admin/docs', '/admin/data']);

/** Buttons: the file that shows it, the permission it asks for there, and the call it makes. */
const P = 'pages/admin/';
const C = 'components/admin/';
const BUTTONS: [file: string, perms: string[], method: 'get' | 'post' | 'put' | 'patch' | 'delete', path: string][] = [
  [`${P}AdminCustomersPage.tsx`, ['customers.edit'], 'post', '/customers'],
  [`${P}AdminCustomersPage.tsx`, ['customers.import'], 'post', '/imports/dry-run'],
  [`${P}AdminCustomerDetailPage.tsx`, ['customers.edit'], 'patch', `/customers/${ID}`],
  [`${P}AdminCustomerDetailPage.tsx`, ['customers.suspend'], 'patch', `/customers/${ID}/status`],
  [`${P}AdminCustomerDetailPage.tsx`, ['customers.extend'], 'post', `/customers/${ID}/extend`],
  [`${P}AdminCustomerDetailPage.tsx`, ['credentials.reveal', 'customers.search'], 'post', `/service-accounts/${ID}/reveal`],
  [`${P}AdminCustomerDetailPage.tsx`, ['network.manage'], 'post', `/service-accounts/${ID}/password`],
  [`${P}AdminCustomerDetailPage.tsx`, ['settings.rules'], 'post', `/customers/${ID}/legal-hold`],
  [`${P}AdminRequestsPage.tsx`, ['requests.manage'], 'post', '/connection-requests'],
  [`${P}AdminRequestsPage.tsx`, ['settings.rules'], 'get', '/connection-requests/settings'],
  [`${C}requests/RequestSheet.tsx`, ['requests.manage'], 'post', `/connection-requests/${ID}/contacted`],
  [`${C}requests/RequestSheet.tsx`, ['requests.manage', 'jobs.manage'], 'post', `/connection-requests/${ID}/book`],
  [`${P}AdminCustomersPage.tsx`, ['customers.bulk'], 'post', '/customer-changes/preview'],
  [`${C}requests/MoveSheet.tsx`, ['requests.manage'], 'post', `/house-moves/${ID}/offer`],
  [`${C}requests/MoveSheet.tsx`, ['requests.manage', 'jobs.manage'], 'post', `/house-moves/${ID}/book`],
  [`${C}requests/MoveSheet.tsx`, ['requests.manage', 'customers.suspend'], 'post', `/house-moves/${ID}/pause`],
  [`${P}AdminPaymentsPage.tsx`, ['payments.approve'], 'post', `/payments/${ID}/approve`],
  [`${P}AdminPaymentsPage.tsx`, ['payments.refund'], 'post', `/payments/${ID}/reversals`],
  [`${P}AdminPaymentsPage.tsx`, ['payments.import'], 'post', '/payments/statements/preview'],
  [`${P}AdminPlansPage.tsx`, ['plans.manage'], 'post', '/plans'],
  [`${P}AdminDocumentsPage.tsx`, ['invoices.manage'], 'post', '/finance/documents'],
  [`${P}AdminExpensesPage.tsx`, ['expenses.manage'], 'post', '/finance/expenses'],
  [`${P}AdminExpensesPage.tsx`, ['settings.payments'], 'put', '/finance/tax'],
  [`${P}AdminTaxPage.tsx`, ['tax.manage'], 'put', '/tax/details'],
  [`${P}AdminTaxPage.tsx`, ['tax.manage'], 'post', '/tax/test'],
  [`${P}AdminCompensationPage.tsx`, ['compensation.manage'], 'post', '/compensation/preview'],
  [`${P}AdminCompensationPage.tsx`, ['compensation.approve'], 'post', `/compensation/${ID}/decide`],
  [`${P}AdminCompensationPage.tsx`, ['settings.rules'], 'put', '/compensation/policy'],
  [`${P}AdminSmartTicketsPage.tsx`, ['tickets.respond'], 'patch', `/tickets/${ID}`],
  [`${P}AdminSmartTicketsPage.tsx`, ['tickets.resolve'], 'post', '/tickets/bulk-resolve'],
  [`${P}AdminIncidentsPage.tsx`, ['network.incidents'], 'post', '/incidents'],
  [`${P}AdminIncidentsPage.tsx`, ['settings.rules'], 'put', '/incidents/settings'],
  [`${P}AdminJobsPage.tsx`, ['jobs.manage'], 'post', '/jobs'],
  [`${P}AdminRoutersPage.tsx`, ['network.manage', 'settings.rules'], 'post', '/network/routers'],
  [`${P}AdminRoutersPage.tsx`, ['settings.payments'], 'get', '/payments/routes'],
  [`${P}AdminDevicesPage.tsx`, ['network.manage'], 'post', `/customers/${ID}/router/reboot`],
  [`${P}AdminIpAddressesPage.tsx`, ['network.manage'], 'post', '/ip-pools'],
  [`${P}AdminNetworkMapPage.tsx`, ['network.manage'], 'post', '/network/map/nodes'],
  [`${P}AdminEquipmentPage.tsx`, ['equipment.manage'], 'post', '/network/equipment'],
  [`${P}AdminRouterUpdatesPage.tsx`, ['network.updates'], 'post', '/network/updates/runs'],
  [`${P}AdminRouterUpdatesPage.tsx`, ['settings.rules'], 'put', '/network/updates/settings'],
  [`${P}AdminWifiVouchersPage.tsx`, ['access_codes.manage'], 'post', '/access-vouchers/batches'],
  [`${P}AdminResellersPage.tsx`, ['resellers.manage'], 'post', '/resellers'],
  [`${P}AdminInboxPage.tsx`, ['inbox.reply'], 'post', `/inbox/${ID}/take`],
  [`${P}AdminTemplatesPage.tsx`, ['templates.manage'], 'post', '/message-templates'],
  [`${P}AdminCampaignsPage.tsx`, ['campaigns.manage'], 'post', '/campaigns'],
  [`${P}AdminStaffPage.tsx`, ['staff.manage'], 'post', '/staff/invite'],
  [`${P}AdminRolesPage.tsx`, ['roles.manage'], 'post', '/roles/clone'],
  [`${P}AdminAssistantPage.tsx`, ['assistant.manage'], 'patch', '/assistant/settings'],
];

describe('Ready-made roles: the button and the server agree', () => {
  let ctx: TestContext;
  let t: TenantFixture;
  beforeAll(async () => {
    ctx = await createTestContext();
    t = await setupTenant(ctx);
    // Hidden tax invoices answer like an unknown address (see tax.e2e-spec); here they are open.
    await ctx.admin.query(`update tax_stage set stage = 'all'`);
  });
  afterAll(async () => {
    await ctx.admin.query(`update tax_stage set stage = 'hidden'`);
    await ctx.close();
  });

  it('the console and the server know the same permissions and ready-made roles', () => {
    expect(web.PERMISSIONS.map((p) => p.code).sort()).toEqual([...PERMISSION_CODES].sort());
    for (const r of PRESET_ROLES) {
      const shown = web.PRESET_ROLES.find((w) => w.slug === r.slug)!;
      expect([r.slug, [...shown.permissions].sort()]).toEqual([r.slug, [...r.permissions].sort()]);
    }
    const seen = new Set<string>(web.PERMISSIONS.map((p) => p.code).filter((c) => withImpliedPermissions([c]).size > 1));
    expect([...seen].sort()).toEqual(Object.keys(web.IMPLIED_PERMISSIONS).sort());
  });

  it('every menu page and button listed here exists in the console', () => {
    expect(ALL_NAV_LINKS.map((l) => l.to).filter((to) => !PAGE[to] && !NO_GUARD.has(to))).toEqual([]);
    for (const [file, perms] of BUTTONS) {
      const text = readFileSync(join(WEB, file), 'utf8');
      for (const p of perms.filter((x) => x !== 'customers.search')) expect([file, p, text.includes(`"${p}"`)]).toEqual([file, p, true]);
    }
  });

  it.each(PRESET_ROLES.map((r) => r.slug))('%s', async (slug) => {
    const s = await inviteStaff(ctx, t, slug);
    const granted = ((await ctx.http().get('/auth/me').set(auth(s.token)).expect(200)).body.permissions ?? []) as string[];
    const held = new Set(granted);
    expect([...held].sort()).toEqual([...withImpliedPermissions(PRESET_ROLES.find((r) => r.slug === slug)!.permissions)].sort());

    const wrong: string[] = [];
    const refused = async (method: 'get' | 'post' | 'put' | 'patch' | 'delete', path: string) => {
      const r = await ctx.http()[method](path).set(auth(s.token)).send(method === 'get' ? undefined : {});
      if (r.status >= 500 || /^Cannot (GET|POST|PUT|PATCH|DELETE) /.test(String(r.body.message))) wrong.push(`${method} ${path} answered ${r.status}: is the address right?`);
      return r.status === 403 && r.body.error === 'MISSING_PERMISSION';
    };
    for (const l of ALL_NAV_LINKS) {
      if (NO_GUARD.has(l.to)) continue;
      const shown = l.perm === undefined || [l.perm].flat().some((p) => held.has(p));
      const no = await refused('get', PAGE[l.to]);
      if (shown === no) wrong.push(`${l.label}: ${shown ? 'in the menu, but the server refuses' : 'not in the menu, but the server allows'} ${PAGE[l.to]}`);
    }
    for (const [file, perms, method, path] of BUTTONS) {
      const shown = perms.every((p) => held.has(p));
      const no = await refused(method, path);
      if (shown === no) wrong.push(`${file.split('/').pop()}: ${shown ? 'button, but the server refuses' : 'no button, but the server allows'} ${method} ${path}`);
    }
    expect(wrong).toEqual([]);
  });

  it('each part of Business settings changes only its own fields', async () => {
    const roles = (await ctx.http().get('/roles').set(auth(t.ownerToken)).expect(200)).body.data as { id: string; slug: string }[];
    const fields: Record<string, object> = {
      'settings.brand': { supportBanner: 'Hello' },
      'settings.payments': { providers: {} },
      'settings.app': { featureFlags: { referrals: true } },
      'settings.messages': { notificationPrefs: { enableInApp: true } },
    };
    const s = await inviteStaff(ctx, t, 'marketing');
    const marketing = roles.find((r) => r.slug === 'marketing')!.id;
    await stepUp(ctx, t.ownerToken, t.ownerEmail);
    for (const part of SETTINGS_PARTS) {
      await ctx.http().put(`/roles/${marketing}/permissions`).set(auth(t.ownerToken)).send({ permissions: ['overview.view', part] }).expect(200);
      await ctx.http().get('/tenant/config').set(auth(s.token)).expect(200);
      for (const [p, body] of Object.entries(fields)) await ctx.http().patch('/tenant/config').set(auth(s.token)).send(body).expect(p === part ? 200 : 403);
    }
  });

  it('a role from before the split keeps every part until somebody edits it', async () => {
    const s = await inviteStaff(ctx, t, 'accounting');
    const role = (await ctx.http().get('/roles').set(auth(t.ownerToken))).body.data.find((r: { slug: string }) => r.slug === 'accounting');
    await ctx.admin.query(`insert into staff_role_permissions (tenant_id, role_id, permission_code) values ($1, $2, 'settings.manage')`, [t.tenantId, role.id]);
    const has = async () => ((await ctx.http().get('/auth/me').set(auth(s.token)).expect(200)).body.permissions as string[]).filter((p) => p.startsWith('settings.')).sort();
    expect(await has()).toEqual([...SETTINGS_PARTS].sort());
    const shown = (await ctx.http().get('/roles').set(auth(t.ownerToken))).body.data.find((r: { slug: string }) => r.slug === 'accounting').permissions as string[];
    expect(shown).toEqual(expect.arrayContaining([...SETTINGS_PARTS]));
    expect(shown).not.toContain('settings.manage');
    await ctx.http().put(`/roles/${role.id}/permissions`).set(auth(t.ownerToken)).send({ permissions: shown.filter((p) => p !== 'settings.payments') }).expect(200);
    expect(await has()).toEqual(['settings.app', 'settings.brand', 'settings.messages', 'settings.rules']);
  });
});
