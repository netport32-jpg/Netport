import { PERMISSION_CODES, PRESET_ROLES, hasAllPermissions } from './permissions';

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
