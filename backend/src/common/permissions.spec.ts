import { PERMISSION_CODES, PRESET_ROLES, hasAllPermissions, withImpliedPermissions } from './permissions';

describe('hasAllPermissions', () => {
  const held = new Set(['payments.view', 'customers.view']);

  it('requires every listed permission (AND)', () => {
    expect(hasAllPermissions(held, ['payments.view'])).toBe(true);
    expect(hasAllPermissions(held, ['payments.view', 'customers.view'])).toBe(true);
    expect(hasAllPermissions(held, ['payments.view', 'payments.export'])).toBe(false);
  });

  it('allows an empty requirement', () => {
    expect(hasAllPermissions(new Set(), [])).toBe(true);
  });

  it('preset roles only reference known permission codes', () => {
    const known = new Set<string>(PERMISSION_CODES);
    for (const role of PRESET_ROLES) for (const p of role.permissions) expect(known.has(p)).toBe(true);
  });
});

describe('least-privilege presets', () => {
  const preset = (slug: string) => new Set<string>(PRESET_ROLES.find((r) => r.slug === slug)!.permissions);

  it('technical support and accounting find customers by search but cannot browse the list', () => {
    for (const slug of ['tech_support', 'accounting']) {
      expect(preset(slug).has('customers.search')).toBe(true);
      expect(preset(slug).has('customers.view')).toBe(false);
    }
  });

  it('every preset role sees the Overview', () => {
    for (const role of PRESET_ROLES) expect(role.permissions).toContain('overview.view');
  });
});

describe('withImpliedPermissions', () => {
  it('adds what a wider permission includes', () => {
    const s = withImpliedPermissions(['customers.view', 'equipment.manage']);
    expect(s.has('customers.search')).toBe(true);
    expect(s.has('equipment.view')).toBe(true);
  });

  it('never widens a narrow permission', () => {
    const s = withImpliedPermissions(['customers.search', 'equipment.view']);
    expect(s.has('customers.view')).toBe(false);
    expect(s.has('equipment.manage')).toBe(false);
  });
});
