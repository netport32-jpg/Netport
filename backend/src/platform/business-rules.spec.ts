import { addMonths, ageKey, daysLate, falling, lastCompleteMonth, monthOf, movements, trialProgress } from './business-rules';

const bill = (tenantId: string, month: string, kes: number) => ({ tenantId, month, kes });

describe('business figures', () => {
  it('counts months as Nairobi does', () => {
    expect(monthOf(new Date('2026-12-31T20:59:59Z'))).toBe('2026-12');
    expect(monthOf(new Date('2026-12-31T21:00:00Z'))).toBe('2027-01');
    expect(addMonths('2027-01', -2)).toBe('2026-11');
    expect(lastCompleteMonth(new Date('2026-12-31T21:30:00Z'))).toBe('2026-11');
  });

  it('splits every change into new, grown, shrunk and lost, and always adds up', () => {
    const now = new Date('2027-01-10T09:00:00Z');
    const rows = movements(
      [
        bill('a', '2026-09', 1000), bill('b', '2026-09', 500), bill('c', '2026-09', 300),
        bill('a', '2026-10', 1500), bill('b', '2026-10', 400), bill('d', '2026-10', 200),
        // Nobody in November; c comes back in December.
        bill('a', '2026-12', 1500), bill('c', '2026-12', 300),
      ],
      now,
    );
    expect(rows.map((r) => r.month)).toEqual(['2026-09', '2026-10', '2026-11', '2026-12']);
    expect(rows[0]).toMatchObject({ startKes: 0, newKes: 1800, endKes: 1800, newIsps: 3, paying: 3 });
    expect(rows[1]).toMatchObject({ startKes: 1800, newKes: 200, grownKes: 500, shrunkKes: 100, lostKes: 300, endKes: 2100, newIsps: 1, lostIsps: 1 });
    expect(rows[2]).toMatchObject({ lostKes: 2100, endKes: 0, paying: 0, complete: true });
    expect(rows[3]).toMatchObject({ newKes: 1800, complete: false });
    for (const r of rows) expect(r.startKes + r.newKes + r.grownKes - r.shrunkKes - r.lostKes).toBe(r.endKes);
  });

  it('keeps the last months only, still compared with the one before', () => {
    const rows = movements([bill('a', '2026-01', 10), bill('a', '2026-02', 30), bill('a', '2026-03', 20)], new Date('2026-08-01T00:00:00Z'), 2);
    expect(rows.map((r) => [r.month, r.grownKes, r.shrunkKes])).toEqual([['2026-02', 20, 0], ['2026-03', 0, 10]]);
    expect(movements([], new Date())).toEqual([]);
  });

  it('a bill paid fully in advance is income, a bill of nothing is not a customer', () => {
    const [r] = movements([bill('a', '2026-09', 0)], new Date('2027-01-10T00:00:00Z'));
    expect(r).toMatchObject({ newIsps: 0, paying: 0, endKes: 0 });
  });

  it('ages bills by Nairobi days', () => {
    const due = new Date('2027-01-05T20:00:00Z'); // 23:00 on the 5th
    expect(daysLate(due, new Date('2027-01-05T20:59:00Z'))).toBe(0);
    expect(daysLate(due, new Date('2027-01-05T21:00:00Z'))).toBe(1);
    expect([0, 1, 7, 8, 30, 31, 60, 61].map(ageKey)).toEqual(['not_due', '1_7', '1_7', '8_30', '8_30', '31_60', '31_60', 'over_60']);
  });

  it('finds the first step an ISP has not done', () => {
    const all = { router: true, customer: true, payment: true, paid_netport: true };
    expect(trialProgress(all)).toEqual({ reached: 5, next: null });
    expect(trialProgress({ ...all, router: false })).toEqual({ reached: 1, next: 'router' });
    expect(trialProgress({ ...all, payment: false, paid_netport: false })).toEqual({ reached: 3, next: 'payment' });
  });

  it('calls it falling only from ten customers up and a tenth down', () => {
    expect(falling(90, 100)).toBe(-10);
    expect(falling(91, 100)).toBeNull();
    expect(falling(1, 9)).toBeNull();
    expect(falling(5, null)).toBeNull();
  });
});
