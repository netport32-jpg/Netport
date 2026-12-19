/** Mirror of src/lib/rbac.ts. Codes are the contract between UI gating and server guards. */
export const PERMISSION_CODES = [
  'customers.view',
  'customers.edit',
  'customers.suspend',
  'customers.import',
  'customers.extend',
  'credentials.reveal',
  'plans.view',
  'plans.manage',
  'payments.view',
  'payments.refund',
  'payments.approve',
  'payments.export',
  'finance.view',
  'tickets.view',
  'tickets.respond',
  'tickets.resolve',
  'network.view',
  'network.manage',
  'network.incidents',
  'network.updates',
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
  'broadcasts.send',
  'analytics.view',
  'settings.manage',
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
  'inbox.view',
  'inbox.reply',
  'assistant.manage',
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
    description: 'Front-line agents handling tickets and customer queries.',
    permissions: ['customers.view', 'customers.extend', 'tickets.view', 'tickets.respond', 'tickets.resolve', 'vouchers.view', 'feedback.view', 'feedback.request', 'compensation.manage', 'jobs.view', 'inbox.view', 'inbox.reply'],
    limits: { extendDays: 3 },
  },
  {
    slug: 'accounting',
    name: 'Accounting',
    description: 'Finance team handling reconciliation and refunds.',
    permissions: ['customers.view', 'payments.view', 'payments.refund', 'payments.approve', 'payments.export', 'finance.view', 'analytics.view', 'resellers.view', 'access_codes.view', 'compensation.approve', 'compliance.export'],
  },
  {
    slug: 'marketing',
    name: 'Marketing',
    description: 'Growth team running campaigns and vouchers.',
    permissions: [
      'customers.view',
      'campaigns.view',
      'campaigns.manage',
      'vouchers.view',
      'vouchers.manage',
      'broadcasts.send',
      'analytics.view',
      'referrals.view',
      'referrals.manage',
      'feedback.view',
      'resellers.view',
      'resellers.manage',
      'access_codes.view',
      'access_codes.manage',
    ],
  },
  {
    slug: 'tech_support',
    name: 'Technical Support',
    description: 'Network engineers handling outages and router issues.',
    permissions: ['customers.view', 'tickets.view', 'tickets.respond', 'tickets.resolve', 'network.view', 'network.manage', 'network.incidents', 'credentials.reveal', 'jobs.view', 'jobs.work', 'network.updates', 'inbox.view'],
  },
];

/** AND semantics: every required code must be held. Empty requirement = allowed. */
export function hasAllPermissions(held: ReadonlySet<string>, required: readonly string[]): boolean {
  return required.every((c) => held.has(c));
}

/** Holding any of these makes MFA mandatory (§7.3), whatever the tenant's policy. */
export const MFA_REQUIRED_PERMISSIONS: readonly PermissionCode[] = [
  'payments.approve',
  'payments.refund',
  'settings.manage',
  'staff.manage',
  'roles.manage',
];
