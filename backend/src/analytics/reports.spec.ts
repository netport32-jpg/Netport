import { bucketFor, daysBetween, teamScore } from './reports.service';

describe('report helpers', () => {
  it('picks readable chart buckets', () => {
    expect(bucketFor(1)).toBe('day');
    expect(bucketFor(62)).toBe('day');
    expect(bucketFor(63)).toBe('week');
    expect(bucketFor(201)).toBe('month');
  });

  it('counts both ends of a range and rejects bad ones', () => {
    expect(daysBetween('2026-12-01', '2026-12-01')).toBe(1);
    expect(daysBetween('2026-12-01', '2026-12-31')).toBe(31);
    expect(() => daysBetween('2026-12-05', '2026-12-01')).toThrow();
    expect(() => daysBetween('2026-1-1', '2026-12-01')).toThrow();
    expect(() => daysBetween('2024-01-01', '2026-12-01')).toThrow();
  });

  it('weights work by ratings only once there are three', () => {
    expect(teamScore({ ticketsResolved: 4, jobsDone: 3, rating: 1, ratings: 2 })).toBe(10);
    expect(teamScore({ ticketsResolved: 4, jobsDone: 3, rating: 5, ratings: 3 })).toBe(10);
    expect(teamScore({ ticketsResolved: 4, jobsDone: 3, rating: 2, ratings: 5 })).toBe(7);
    expect(teamScore({ ticketsResolved: 0, jobsDone: 0, rating: null, ratings: 0 })).toBe(0);
  });
});
