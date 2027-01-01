import { askProblem, findClashes, isHomeVisit, nairobiDayOf, nairobiRange, visitWords } from './job-rules';

const at = (s: string) => new Date(`${s}+03:00`);

describe('visit times', () => {
  it('a day starts at midnight in Nairobi, not in London', () => {
    expect(nairobiRange('2027-01-05', 1)).toEqual({ from: new Date('2027-01-04T21:00:00Z'), to: new Date('2027-01-05T21:00:00Z') });
    expect(nairobiDayOf(new Date('2027-01-04T20:59:59Z'))).toBe('2027-01-04');
    expect(nairobiDayOf(new Date('2027-01-04T21:00:00Z'))).toBe('2027-01-05');
    expect(nairobiRange('2027-02-30', 1)).toBeNull();
    expect(nairobiRange('tomorrow', 1)).toBeNull();
  });

  it('warns only when one technician has overlapping visits', () => {
    const v = (id: string, who: string | null, start: string, end: string | null) => ({ id, assigneeId: who, start: at(start), end: end ? at(end) : null });
    const c = findClashes([
      v('a', 'peter', '2027-01-05T09:00:00', '2027-01-05T11:00:00'),
      v('b', 'peter', '2027-01-05T10:00:00', null),
      v('c', 'peter', '2027-01-05T11:00:00', '2027-01-05T12:00:00'),
      v('d', 'mary', '2027-01-05T09:30:00', '2027-01-05T10:00:00'),
      v('e', null, '2027-01-05T09:30:00', '2027-01-05T10:00:00'),
      v('f', null, '2027-01-05T09:30:00', '2027-01-05T10:00:00'),
    ]);
    // b has no end: it counts as one hour, so it stops when c starts.
    expect(Object.fromEntries(c)).toEqual({ a: ['b'], b: ['a'] });
  });

  it('finds every overlap of a long visit, across midnight too', () => {
    const c = findClashes([
      { id: 'long', assigneeId: 'p', start: at('2027-01-05T22:00:00'), end: at('2027-01-06T02:00:00') },
      { id: 'x', assigneeId: 'p', start: at('2027-01-05T22:30:00'), end: at('2027-01-05T23:00:00') },
      { id: 'y', assigneeId: 'p', start: at('2027-01-06T01:30:00'), end: at('2027-01-06T03:00:00') },
    ]);
    expect(c.get('long')).toEqual(['x', 'y']);
    expect(c.get('x')).toEqual(['long']);
  });

  it('writes times as Nairobi reads them', () => {
    expect(visitWords(new Date('2027-01-04T21:30:00Z'), new Date('2027-01-04T23:00:00Z'))).toMatch(/^Tue,? 5 Jan, 00:30 to 02:00$/);
  });

  it('a customer may ask for a sensible time only', () => {
    const now = at('2027-01-05T08:00:00');
    expect(askProblem(at('2027-01-05T09:00:00'), at('2027-01-05T12:00:00'), now)).toBeNull();
    expect(askProblem(at('2027-01-05T08:59:00'), at('2027-01-05T12:00:00'), now)).toMatch(/one hour/);
    expect(askProblem(at('2027-04-05T09:00:00'), at('2027-04-05T12:00:00'), now)).toMatch(/60 days/);
    expect(askProblem(at('2027-01-06T12:00:00'), at('2027-01-06T12:00:00'), now)).toMatch(/after/);
    expect(askProblem(at('2027-01-06T06:00:00'), at('2027-01-06T19:00:00'), now)).toMatch(/part of a day/);
  });

  it('outage and site work is not a home visit', () => {
    expect(isHomeVisit('incident', 'c')).toBe(false);
    expect(isHomeVisit('repair', null)).toBe(false);
    expect(isHomeVisit('repair', 'c')).toBe(true);
  });
});
