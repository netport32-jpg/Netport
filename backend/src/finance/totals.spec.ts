import { documentTotals, vatInside } from './totals';

const line = (unitPrice: number, quantity = 1, taxable = true) => ({ description: 'x', quantity, unitPrice, taxable });

describe('documentTotals', () => {
  it('takes 16% VAT out of inclusive prices', () => {
    expect(documentTotals([line(11_600)], 1600, true)).toMatchObject({ subtotal: 10_000, taxAmount: 1_600, total: 11_600 });
  });
  it('adds 16% VAT on top of exclusive prices', () => {
    expect(documentTotals([line(5_000, 2)], 1600, false)).toMatchObject({ subtotal: 10_000, taxAmount: 1_600, total: 11_600 });
  });
  it('leaves exempt lines out of VAT', () => {
    expect(documentTotals([line(10_000), line(3_000, 1, false)], 1600, false)).toMatchObject({ subtotal: 13_000, taxAmount: 1_600, total: 14_600 });
  });
  it('no VAT when not registered', () => {
    expect(documentTotals([line(999, 3)], 0, true)).toMatchObject({ subtotal: 2_997, taxAmount: 0, total: 2_997 });
  });
  it('matches the database trigger for inclusive invoice amounts', () => {
    expect(vatInside(2_500, 1600)).toBe(345);
    expect(vatInside(2_500, 0)).toBe(0);
  });
});

import { canMoveDocument } from './finance.service';
describe('canMoveDocument', () => {
  it('invoices go draft → sent → paid, never back', () => {
    expect(canMoveDocument('invoice', 'draft', 'sent')).toBe(true);
    expect(canMoveDocument('invoice', 'sent', 'paid')).toBe(true);
    expect(canMoveDocument('invoice', 'paid', 'void')).toBe(false);
    expect(canMoveDocument('invoice', 'sent', 'accepted')).toBe(false);
  });
  it('quotes can be accepted or declined, and a declined quote re-sent', () => {
    expect(canMoveDocument('quote', 'sent', 'accepted')).toBe(true);
    expect(canMoveDocument('quote', 'declined', 'sent')).toBe(true);
    expect(canMoveDocument('quote', 'sent', 'paid')).toBe(false);
  });
});
