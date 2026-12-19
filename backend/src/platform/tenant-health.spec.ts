import { scoreHealth, type HealthSignals } from './tenant-health';

const healthy: HealthSignals = {
  ageDays: 90,
  daysSinceStaffSeen: 0,
  paymentsOk: 95,
  paymentsFailed: 5,
  routers: 4,
  monitored: 4,
  routersOnline: 4,
  activeNow: 200,
  active30dAgo: 190,
  openTickets: 3,
  overdueTickets: 0,
  invoiceDaysOverdue: null,
};
const score = (over: Partial<HealthSignals>) => scoreHealth({ ...healthy, ...over });

describe('tenant health', () => {
  it('is green with nothing to report', () => expect(score({})).toEqual({ level: 'green', score: 100, reasons: [] }));

  it.each<[string, Partial<HealthSignals>, string, string]>([
    ['nobody signs in', { daysSinceStaffSeen: 15 }, 'logins', 'red'],
    ['a quiet week', { daysSinceStaffSeen: 8 }, 'logins', 'amber'],
    ['payments mostly failing', { paymentsOk: 4, paymentsFailed: 8 }, 'payments', 'red'],
    ['every router down', { routersOnline: 0 }, 'routers', 'red'],
    ['a quarter of the routers down', { routersOnline: 3 }, 'routers', 'amber'],
    ['subscribers leaving', { activeNow: 130 }, 'growth', 'red'],
    ['our invoice a week late', { invoiceDaysOverdue: 7 }, 'billing', 'red'],
    ['no router after a week', { routers: 0, monitored: 0, routersOnline: 0 }, 'onboarding', 'amber'],
  ])('%s', (_n, over, key, level) => expect(score(over)).toMatchObject({ level, reasons: [{ key, level }] }));

  it('does not judge what it cannot see', () => {
    expect(score({ monitored: 0, routersOnline: 0 }).level).toBe('green'); // routers that never report in
    expect(score({ paymentsOk: 1, paymentsFailed: 3 }).level).toBe('green'); // too few payments
    const brandNew = { ageDays: 1, daysSinceStaffSeen: null, routers: 0, monitored: 0, routersOnline: 0, activeNow: 0, active30dAgo: null };
    expect(score(brandNew).level).toBe('green');
  });

  it('three small problems are one big one', () => {
    expect(score({ daysSinceStaffSeen: 8, routersOnline: 3, invoiceDaysOverdue: 2 })).toMatchObject({ level: 'red', score: 55 });
  });
});
