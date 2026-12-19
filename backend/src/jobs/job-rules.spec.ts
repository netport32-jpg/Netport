import { canMove, confirmCodeMatches, defaultChecklist, defaultDue, firstName, hashConfirmCode, needsCustomerSignOff, newConfirmCode } from './job-rules';

describe('job rules', () => {
  it('starts each type with a checklist, or the one given', () => {
    const c = defaultChecklist('install');
    expect(c.length).toBeGreaterThan(3);
    expect(c.every((i) => !i.done && i.id.length === 36)).toBe(true);
    expect(defaultChecklist('repair', [' Swap PSU ']).map((i) => i.label)).toEqual(['Swap PSU']);
  });

  it('sets the due time from the priority', () => {
    const t = new Date('2026-12-01T08:00:00Z');
    expect(defaultDue('urgent', t).toISOString()).toBe('2026-12-01T12:00:00.000Z');
    expect(defaultDue('normal', t).toISOString()).toBe('2026-12-04T08:00:00.000Z');
  });

  it('only moves forward (and cancel is final)', () => {
    expect(canMove('open', 'en_route')).toBe(true);
    expect(canMove('en_route', 'on_site')).toBe(true);
    expect(canMove('on_site', 'done')).toBe(true);
    expect(canMove('done', 'open')).toBe(false);
    expect(canMove('cancelled', 'scheduled')).toBe(false);
    expect(canMove('open', 'done')).toBe(false);
  });

  it('needs customer sign-off only for work at a customer', () => {
    expect(needsCustomerSignOff('install', 'c1')).toBe(true);
    expect(needsCustomerSignOff('incident', 'c1')).toBe(false);
    expect(needsCustomerSignOff('repair', null)).toBe(false);
  });

  it('checks the sign-off code against the job it was made for', () => {
    const code = newConfirmCode();
    expect(code).toMatch(/^\d{6}$/);
    const h = hashConfirmCode('job-1', code);
    expect(confirmCodeMatches('job-1', code, h)).toBe(true);
    expect(confirmCodeMatches('job-2', code, h)).toBe(false);
    expect(confirmCodeMatches('job-1', '12345', h)).toBe(false);
    expect(confirmCodeMatches('job-1', code, null)).toBe(false);
  });

  it('shows customers a first name only', () => {
    expect(firstName('Peter Mwangi Kamau')).toBe('Peter');
    expect(firstName('')).toBe('Your technician');
  });
});
