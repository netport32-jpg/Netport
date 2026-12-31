import { maskPhone } from '../common/phone';
import { LINK_LIVES_MS, linkExpired, nairobiDay, payFailText, paymentWanted, publicCloseReason, requestRef, searchTerms, timeBackSeconds, trackingSteps, workingCutoff, type StepInput } from './connection-rules';

const eat = (s: string) => new Date(`${s}:00+03:00`);

describe('working hours (Mon-Sat 08:00-18:00 Nairobi)', () => {
  it.each([
    // 2026-11-23 is a Monday.
    ['same day', '2026-11-23T14:00', 2, '2026-11-23T12:00'],
    ['over a night', '2026-11-24T09:00', 2, '2026-11-23T17:00'],
    ['over a Sunday', '2026-11-23T09:00', 2, '2026-11-21T17:00'],
    ['asked on a Sunday', '2026-11-22T15:00', 1, '2026-11-21T17:00'],
    ['before opening', '2026-11-24T07:00', 1, '2026-11-23T17:00'],
    ['after closing', '2026-11-23T22:00', 1, '2026-11-23T17:00'],
    ['the longest wait', '2026-11-28T18:00', 48, '2026-11-24T10:00'],
  ])('%s', (_name, now, hours, cutoff) => {
    expect(workingCutoff(eat(now), hours).toISOString()).toBe(eat(cutoff).toISOString());
  });

  it('a request sent at night is due two hours after opening, not before', () => {
    const asked = eat('2026-11-23T21:00');
    expect(asked <= workingCutoff(eat('2026-11-24T09:59'), 2)).toBe(false);
    expect(asked <= workingCutoff(eat('2026-11-24T10:01'), 2)).toBe(true);
  });
});

describe('tracking steps', () => {
  const at = (h: number) => new Date(Date.UTC(2026, 10, 23, h));
  const base: StepInput = { status: 'new', payWhen: 'after_install', createdAt: at(1), contactedAt: null, bookedAt: null, enRouteAt: null, installedAt: null, paidAt: null, connectedAt: null };
  const show = (r: Partial<StepInput>) => trackingSteps({ ...base, ...r }).map((s) => `${s.key}:${s.state}`);

  it('shows what is done, next and left', () => {
    expect(show({})).toEqual(['received:done', 'contacted:current', 'booked:todo', 'on_the_way:todo', 'installed:todo', 'paid:todo', 'connected:todo']);
    expect(show({ status: 'installed', contactedAt: at(2), bookedAt: at(3), installedAt: at(5) }).slice(3)).toEqual(['on_the_way:done', 'installed:done', 'paid:current', 'connected:todo']);
  });

  it('never says a step happened before it did', () => {
    const labels = (r: Partial<StepInput>) => trackingSteps({ ...base, ...r }).map((s) => s.label);
    expect(labels({}).slice(0, 2)).toEqual(['Request received', 'We will call you']);
    expect(labels({ status: 'booked', contactedAt: at(2), bookedAt: at(3) }).slice(1, 5)).toEqual(['We called you', 'Visit booked', 'Technician comes to you', 'Installation']);
  });

  it.each([
    ['cancelled', 'Request cancelled by user', 'The prompt was cancelled.'],
    ['failed', 'The balance is insufficient for the transaction.', 'There was not enough money in the M-Pesa account.'],
    ['failed', 'The initiator information is invalid.', 'The M-Pesa PIN was not right.'],
    ['failed', 'DS timeout user cannot be reached', 'The prompt was not answered in time.'],
    ['failed', 'Peter says this looks fake', 'You can try again.'],
  ])('a %s payment is explained simply: %s', (status, reason, text) => expect(payFailText(status, reason)).toBe(text));

  it('puts paying before the visit when the ISP asks for that', () => {
    expect(show({ payWhen: 'before_visit', status: 'booked', contactedAt: at(2), bookedAt: at(3) })).toEqual([
      'received:done', 'contacted:done', 'paid:current', 'booked:done', 'on_the_way:todo', 'installed:todo', 'connected:todo',
    ]);
  });

  it('a closed request has no next step, and staff words stay with staff', () => {
    expect(show({ status: 'cancelled' }).some((s) => s.endsWith('current'))).toBe(false);
    expect(publicCloseReason('cancelled')).toMatch(/closed/);
    expect(publicCloseReason('booked')).toBeNull();
  });
});

describe('money and links', () => {
  it('payment is wanted only after the visit, or once booked when paid first', () => {
    const r = (status: StepInput['status'], payWhen: 'after_install' | 'before_visit', paidAt: Date | null = null) => paymentWanted({ status, payWhen, paidAt });
    expect([r('booked', 'after_install'), r('installed', 'after_install'), r('booked', 'before_visit'), r('contacted', 'before_visit')]).toEqual([false, true, true, false]);
    expect(r('installed', 'after_install', new Date())).toBe(false);
  });

  it('gives waiting time back up to 60 days, never less than nothing', () => {
    const paid = new Date('2026-01-01T00:00:00Z');
    expect(timeBackSeconds(paid, new Date('2026-01-04T00:00:00Z'))).toBe(3 * 86_400);
    expect(timeBackSeconds(paid, new Date('2026-06-01T00:00:00Z'))).toBe(60 * 86_400);
    expect(timeBackSeconds(paid, new Date('2025-12-31T00:00:00Z'))).toBe(0);
  });

  it('a link stops 30 days after the end', () => {
    const now = Date.now();
    expect(linkExpired({ connectedAt: null, closedAt: null }, now)).toBe(false);
    expect(linkExpired({ connectedAt: new Date(now - LINK_LIVES_MS + 1000), closedAt: null }, now)).toBe(false);
    expect(linkExpired({ connectedAt: null, closedAt: new Date(now - LINK_LIVES_MS - 1000) }, now)).toBe(true);
  });
});

describe('writing and searching', () => {
  it('hides the middle of a phone number', () => {
    const masked = maskPhone('254712345678');
    expect(masked).not.toContain('12345');
    expect(masked).toMatch(/678$/);
  });

  it('finds a number however it was typed', () => {
    expect(requestRef(12)).toBe('REQ-0012');
    expect(searchTerms('REQ-0012')).toEqual({ number: 12, phone: null });
    for (const typed of ['0712345678', '+254 712 345 678', '254712345678']) expect(searchTerms(typed).phone).toBe('254712345678');
    expect(searchTerms('Roysambu')).toEqual({ number: null, phone: null });
  });

  it('uses the Nairobi day', () => {
    expect(nairobiDay(0, Date.parse('2026-11-23T22:00:00Z'))).toBe('2026-11-24');
    expect(nairobiDay(60, Date.parse('2026-11-23T10:00:00Z'))).toBe('2027-01-22');
  });
});
