import { staffCard } from './feedback.service';

describe('staffCard', () => {
  it('shows first name and last initial only', () => {
    expect(staffCard({ fullName: 'Peter  Kamau Otieno', department: 'Field', staffNumber: 12, code: 'AB12CD' })).toEqual({
      code: 'AB12CD',
      name: 'Peter O.',
      department: 'Field',
      staffNumber: 12,
    });
  });
  it('keeps a single name as is', () => {
    expect(staffCard({ fullName: 'Wanjiru', department: null, staffNumber: 3, code: 'ZZ9' }).name).toBe('Wanjiru');
  });
});
