import { supportMay, supportPermissions, viewedArea } from './support-access.rules';

const id = '11111111-1111-4111-8111-111111111111';

describe('support access rules', () => {
  it('view can look, and change nothing', () => {
    expect(supportMay('view', 'GET', `/customers/${id}`)).toBe(true);
    for (const m of ['POST', 'PUT', 'PATCH', 'DELETE']) expect(supportMay('view', m, `/customers/${id}`)).toBe(false);
    expect(supportMay('view', 'POST', `/network/service-accounts/${id}/suspend`)).toBe(false);
    expect(supportMay('view', 'POST', '/support-access/session/leave')).toBe(true);
  });

  it('fix adds line repairs only', () => {
    expect(supportMay('fix', 'POST', `/network/service-accounts/${id}/restore`)).toBe(true);
    expect(supportMay('fix', 'POST', `/network/service-accounts/${id}/restore/extra`)).toBe(false);
    expect(supportMay('fix', 'POST', `/customers/${id}/credit`)).toBe(false);
    expect(supportMay('fix', 'DELETE', `/network/nas/${id}`)).toBe(false);
  });

  it('never exports or reads saved passwords', () => {
    for (const p of ['/payments/export.csv', '/compliance/report.pdf', `/network/routers/${id}/removal-script`, '/auth/sessions']) expect(supportMay('fix', 'GET', p)).toBe(false);
    expect(supportMay('view', 'GET', '/auth/me')).toBe(true);
    for (const l of ['view', 'fix'] as const) {
      for (const p of ['settings.manage', 'staff.manage', 'roles.manage', 'payments.export', 'credentials.reveal']) expect(supportPermissions(l).has(p)).toBe(false);
    }
  });

  it('names what was looked at', () => {
    expect(viewedArea(`/customers/${id}/sessions`)).toEqual({ area: 'customers/sessions', id });
    expect(viewedArea('/tickets')).toEqual({ area: 'tickets', id: null });
  });
});
