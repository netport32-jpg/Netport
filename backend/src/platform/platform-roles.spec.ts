import { assertPlatformRole } from './platform-roles';
import { prepayQuote } from './saas-invoicing.service';

describe('assertPlatformRole', () => {
  it('lets owners do anything', () => {
    expect(() => assertPlatformRole('owner', 'DELETE', undefined)).not.toThrow();
    expect(() => assertPlatformRole('owner', 'GET', [])).not.toThrow();
  });
  it('lets everyone read, and nobody but owners write, unless the route says so', () => {
    expect(() => assertPlatformRole('viewer', 'GET', undefined)).not.toThrow();
    expect(() => assertPlatformRole('viewer', 'POST', undefined)).toThrow(/Read-only/);
    expect(() => assertPlatformRole('finance', 'POST', undefined)).toThrow(/Finance/);
    expect(() => assertPlatformRole('finance', 'POST', ['finance'])).not.toThrow();
    expect(() => assertPlatformRole('support', 'POST', ['finance'])).toThrow();
  });
  it('can close reading too (full exports)', () => {
    expect(() => assertPlatformRole('finance', 'GET', [])).toThrow();
  });
});

describe('prepayQuote', () => {
  it('gives 12 months for the price of 10', () => {
    expect(prepayQuote(3000, 12)).toEqual({ months: 12, payKes: 30000, creditKes: 36000, saveKes: 6000 });
  });
  it('gives a small discount on 3 and 6 months', () => {
    expect(prepayQuote(1000, 3)).toEqual({ months: 3, payKes: 2910, creditKes: 3000, saveKes: 90 });
    expect(prepayQuote(1000, 6).payKes).toBe(5580);
  });
});
