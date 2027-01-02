/** Mirror of src/lib/rbac.ts. Codes are the contract between UI gating and server guards. */
export const PERMISSION_CODES = [
  'overview.view',
  'customers.search',
  'customers.view',
  'customers.edit',
  'customers.suspend',
  'customers.import',
  'customers.extend',
  'customers.location',
  'customers.bulk',
  'requests.manage',
  'credentials.reveal',
  'plans.view',
  'plans.manage',
  'billing.manage',
  'payments.view',
  'payments.refund',
  'payments.approve',
  'payments.export',
  'payments.import',
  'finance.view',
  'invoices.manage',
  'expenses.manage',
  'tax.view',
  'tax.manage',
  'tickets.view',
  'tickets.respond',
  'tickets.resolve',
  'network.view',
  'network.manage',
  'network.incidents',
  'network.updates',
  'equipment.view',
  'equipment.manage',
  'jobs.view',
  'jobs.manage',
  'jobs.work',
  'compensation.manage',
  'compensation.approve',
  'compliance.export',
  'campaigns.view',
  'campaigns.manage',
  'vouchers.view',
  'vouchers.manage',
  'messages.view',
  'messages.resend',
  'messages.wallet',
  'messages.gateways',
  'broadcasts.send',
  'templates.manage',
  'analytics.view',
  'settings.brand',
  'settings.payments',
  'settings.app',
  'settings.messages',
  'settings.rules',
  'staff.view',
  'staff.manage',
  'roles.manage',
  'audit.view',
  'feedback.view',
  'feedback.request',
  'referrals.view',
  'referrals.manage',
  'resellers.view',
  'resellers.manage',
  'access_codes.view',
  'access_codes.manage',
  'portal.manage',
  'inbox.view',
  'inbox.reply',
  'assistant.manage',
  'developers.manage',
] as const;

export type PermissionCode = (typeof PERMISSION_CODES)[number];

export type PresetRoleSlug = 'super_admin' | 'customer_service' | 'accounting' | 'marketing' | 'tech_support';

/** Most a role may do without a second approver (§23); null = no limit. Mirrors staff_roles.limits. */
export interface RoleLimits {
  extendDays?: number | null;
}

export const PRESET_ROLES: { slug: PresetRoleSlug; name: string; description: string; permissions: PermissionCode[]; limits?: RoleLimits }[] = [
  {
    slug: 'super_admin',
    name: 'Super Admin',
    description: 'Full access to everything. Reserved for owners.',
    permissions: [...PERMISSION_CODES],
    limits: { extendDays: null },
  },
  {
    slug: 'customer_service',
    name: 'Customer Service',
    description: 'Front-line agents answering customers: tickets, chats and short goodwill extensions.',
    permissions: [
      'overview.view',
      'customers.view',
      'customers.extend',
      'customers.location',
      'requests.manage',
      'plans.view',
      'tickets.view',
      'tickets.respond',
      'tickets.resolve',
      'inbox.view',
      'inbox.reply',
      'messages.view',
      'messages.resend',
      'feedback.view',
      'feedback.request',
      'compensation.manage',
      'jobs.view',
      'vouchers.view',
    ],
    limits: { extendDays: 3 },
  },
  {
    slug: 'accounting',
    name: 'Accounting',
    description: 'Finance team: payments, refunds, reconciliation, invoices and quotes, expenses and paying NetPort. Finds customers by search only.',
    permissions: [
      'overview.view',
      'customers.search',
      'plans.view',
      'payments.view',
      'payments.refund',
      'payments.approve',
      'payments.export',
      'payments.import',
      'messages.view',
      'messages.wallet',
      'finance.view',
      'invoices.manage',
      'expenses.manage',
      'tax.view',
      'tax.manage',
      'compensation.approve',
      'compliance.export',
      'billing.manage',
      'analytics.view',
      'resellers.view',
      'access_codes.view',
    ],
  },
  {
    slug: 'marketing',
    name: 'Marketing',
    description: 'Growth team: campaigns, promo codes, referrals, messages and the hotspot login page.',
    permissions: [
      'overview.view',
      'customers.view',
      'campaigns.view',
      'campaigns.manage',
      'vouchers.view',
      'vouchers.manage',
      'referrals.view',
      'referrals.manage',
      'messages.view',
      'messages.resend',
      'broadcasts.send',
      'templates.manage',
      'feedback.view',
      'analytics.view',
      'resellers.view',
      'resellers.manage',
      'access_codes.view',
      'access_codes.manage',
      'portal.manage',
    ],
  },
  {
    slug: 'tech_support',
    name: 'Technical Support',
    description: 'Network engineers: routers, outages, equipment and field jobs. Finds customers by search only.',
    permissions: [
      'overview.view',
      'customers.search',
      'customers.location',
      'tickets.view',
      'tickets.respond',
      'tickets.resolve',
      'inbox.view',
      'network.view',
      'network.manage',
      'network.incidents',
      'network.updates',
      'credentials.reveal',
      'equipment.view',
      'equipment.manage',
      'jobs.view',
      'jobs.work',
    ],
  },
];

/**
 * Codes that come with another: whoever may browse all customers may also look one up, and
 * whoever may change equipment may see it. Applied when a staff member's permissions are loaded,
 * so guards and the UI only ever check the narrower code.
 */
export const IMPLIED_PERMISSIONS: Readonly<Partial<Record<PermissionCode, readonly PermissionCode[]>>> = {
  'customers.view': ['customers.search'],
  'equipment.manage': ['equipment.view'],
  'messages.resend': ['messages.view'],
  'tax.manage': ['tax.view'],
};

/** The five parts "Change business settings" was split into, one per tab of Business settings. */
export const SETTINGS_PARTS = ['settings.brand', 'settings.payments', 'settings.app', 'settings.messages', 'settings.rules'] as const;
export type SettingsPart = (typeof SETTINGS_PARTS)[number];

/** Not offered any more, but a role that still has it keeps everything it allowed until somebody edits the role. */
export const LEGACY_PERMISSIONS: Readonly<Record<string, readonly PermissionCode[]>> = { 'settings.manage': SETTINGS_PARTS };

export function withoutLegacy(codes: Iterable<string>): string[] {
  return [...new Set([...codes].flatMap((c) => LEGACY_PERMISSIONS[c] ?? [c]))];
}

/** The held codes plus everything they imply. */
export function withImpliedPermissions(codes: Iterable<string>): Set<string> {
  const out = new Set(withoutLegacy(codes));
  for (const c of [...out]) for (const extra of IMPLIED_PERMISSIONS[c as PermissionCode] ?? []) out.add(extra);
  return out;
}

/** AND semantics: every required code must be held. Empty requirement = allowed. */
export function hasAllPermissions(held: ReadonlySet<string>, required: readonly string[]): boolean {
  return required.every((c) => held.has(c));
}

/** Holding any of these makes MFA mandatory (§7.3), whatever the tenant's policy. */
export const MFA_REQUIRED_PERMISSIONS: readonly PermissionCode[] = [
  'payments.approve',
  'payments.refund',
  'payments.import',
  'payments.export',
  'compliance.export',
  'credentials.reveal',
  'network.manage',
  'network.updates',
  ...SETTINGS_PARTS,
  'customers.import',
  'customers.bulk',
  'billing.manage',
  'tax.manage',
  'messages.wallet',
  'messages.gateways',
  'staff.manage',
  'roles.manage',
  'developers.manage',
];
