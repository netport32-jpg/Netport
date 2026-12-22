import { mayOverwrite, outageLikelihood } from './customer-location.service';

describe('mayOverwrite', () => {
  it('anything fills an empty location', () => {
    expect(mayOverwrite(null, 'customer')).toBe(true);
  });
  it('a staff pin always wins and is never replaced by a check-in', () => {
    expect(mayOverwrite('install', 'staff')).toBe(true);
    expect(mayOverwrite('staff', 'install')).toBe(false);
  });
  it('the subscriber can refine only their own share', () => {
    expect(mayOverwrite('customer', 'customer')).toBe(true);
    expect(mayOverwrite('install', 'customer')).toBe(false);
    expect(mayOverwrite('staff', 'customer')).toBe(false);
  });
});

describe('outageLikelihood', () => {
  it('most of an area offline is likely an outage', () => {
    expect(outageLikelihood({ total: 5, offline: 4, tickets24h: 0 })).toBe('likely');
  });
  it('several reports in a day is likely', () => {
    expect(outageLikelihood({ total: 40, offline: 3, tickets24h: 3 })).toBe('likely');
  });
  it('one home switched off is normal', () => {
    expect(outageLikelihood({ total: 20, offline: 1, tickets24h: 0 })).toBe('normal');
  });
  it('a single report is worth a look', () => {
    expect(outageLikelihood({ total: 20, offline: 1, tickets24h: 1 })).toBe('possible');
  });
});
