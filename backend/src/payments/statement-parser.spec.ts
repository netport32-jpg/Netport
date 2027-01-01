import { MAX_STATEMENT_LINES, parseStatement } from './statement-parser';
import { readPulled } from './mpesa/daraja.client';
import { pulledTime } from './mpesa/missed-payments.service';

const NOW = new Date('2026-12-31T12:00:00Z');
const HEAD = 'Receipt No.,Completion Time,Details,Transaction Status,Paid In,Withdrawn,Balance,Other Party Info,A/C No.';
const portal = (...rows: string[]) => parseStatement([HEAD, ...rows].join('\n'), NOW);

describe('statement parser', () => {
  it('reads a portal statement with lines above the heading, blank lines and amounts with commas', () => {
    const s = parseStatement(
      ['MY ISP LIMITED', 'Short Code:,600100', 'Time Period:,From 01-12-2026 To 31-12-2026', '', HEAD, 'TLA1,25-12-2026 10:15:30,Pay Bill from 2547***111,Completed,"1,500.00",,9000,2547***111 - JANE,NP1001', '', 'TLA2,26-12-2026 08:00:00,Pay Bill,Completed,KES 200,,9200,JOHN,np1002'].join('\r\n'),
      NOW,
    );
    expect(s.rows).toEqual([
      { line: 6, code: 'TLA1', amount: 1500, cents: 150000, accountRef: 'NP1001', paidAt: new Date('2026-12-25T07:15:30Z'), payer: '2547***111 - JANE' },
      { line: 8, code: 'TLA2', amount: 200, cents: 20000, accountRef: 'np1002', paidAt: new Date('2026-12-26T05:00:00Z'), payer: 'JOHN' },
    ]);
    expect(s.errors).toEqual([]);
    expect(s.preamble).toContain('600100');
    expect([s.from, s.to]).toEqual([new Date('2026-12-25T07:15:30Z'), new Date('2026-12-26T05:00:00Z')]);
  });

  it('leaves out money going out, failed lines, zero and totals, and counts them', () => {
    const s = portal(
      'TLB1,25-12-2026 10:00:00,Withdrawal,Completed,,500.00,0,,',
      'TLB2,25-12-2026 10:00:00,Charge,Completed,,-15.00,0,,',
      'TLB3,25-12-2026 10:00:00,Pay Bill,Cancelled,300,,0,,NP1',
      'TLB4,25-12-2026 10:00:00,Pay Bill,Completed,0.00,,0,,NP1',
      ',,Total,,300,515,,,',
      'TLB5,25-12-2026 10:00:00,Pay Bill,Completed,100,0.00,0,,NP1',
    );
    expect(s.rows.map((r) => r.code)).toEqual(['TLB5']);
    expect(s.ignored).toBe(5);
    expect(s.errors).toEqual([]);
  });

  it('reads Excel serial dates and Excel numbers as what they are', () => {
    const s = portal('TLC1,46381.5,Pay Bill,Completed,1.5E3,,0,,NP1');
    expect(s.rows[0]).toMatchObject({ cents: 150000, paidAt: new Date('2026-12-25T09:00:00Z') });
  });

  it('reads month names, and month/day order only when the file proves it', () => {
    expect(portal('TLD1,25 Dec 2026 10:00,x,Completed,10,,0,,').rows[0].paidAt).toEqual(new Date('2026-12-25T07:00:00Z'));
    expect(portal('TLD1,05/12/2026 10:00,x,Completed,10,,0,,').rows[0].paidAt).toEqual(new Date('2026-12-05T07:00:00Z'));
    const us = portal('TLD1,12/05/2026 10:00,x,Completed,10,,0,,', 'TLD2,12/25/2026 10:00,x,Completed,10,,0,,');
    expect(us.rows.map((r) => r.paidAt)).toEqual([new Date('2026-12-05T07:00:00Z'), new Date('2026-12-25T07:00:00Z')]);
  });

  it('says what is wrong with a line instead of guessing', () => {
    const s = portal(
      'TLE1,31-02-2026 10:00:00,x,Completed,10,,0,,',
      'TLE2,25-12-2027 10:00:00,x,Completed,10,,0,,',
      'TLE3,25-12-2026 10:00:00,x,Completed,ten,,0,,',
      '1.23E+11,25-12-2026 10:00:00,x,Completed,10,,0,,',
      'TLE5,25-12-2026 10:00:00,x,Completed,10,,0,,',
      'TLE5,25-12-2026 10:00:00,x,Completed,10,,0,,',
      'TLE6,25-12-2026 10:00:00,x,Completed,10,10,0,,',
    );
    expect(s.rows.map((r) => r.code)).toEqual(['TLE5']);
    expect(s.errors.map((e) => [e.line, e.message])).toEqual([
      [2, expect.stringContaining('date')],
      [3, expect.stringContaining('future')],
      [4, expect.stringContaining('amount')],
      [5, expect.stringContaining('Excel changed this code')],
      [7, expect.stringContaining('on line 6')],
      [8, expect.stringContaining('money in and money out')],
    ]);
  });

  it('takes the account number from the details when there is no column for it', () => {
    const s = parseStatement('Receipt No.,Completion Time,Details,Transaction Status,Paid In\nTLF1,25-12-2026 10:00:00,Pay Bill Online from 2547***1 - JANE Acc. NP1001,Completed,10', NOW);
    expect(s.rows[0].accountRef).toBe('NP1001');
  });

  it('reads bank files with semicolons and one amount column with a debit or credit mark', () => {
    const s = parseStatement('Date;Reference;Narration;DR/CR;Amount\n25/12/2026;FT1;Deposit;CR;1,000.00\n26/12/2026;FT2;Fee;DR;50.00', NOW);
    expect(s.rows.map((r) => [r.code, r.cents])).toEqual([['FT1', 100000]]);
    expect(s.ignored).toBe(1);
    // Dates without a time: the last day counts whole.
    expect(s.to).toEqual(new Date('2026-12-26T20:59:59Z'));
  });

  it('gives the same file the same hash, pasted or uploaded', () => {
    const a = portal('TLG1,25-12-2026 10:00:00,x,Completed,10,,0,,').hash;
    expect(parseStatement(`${HEAD}\r\nTLG1,25-12-2026 10:00:00,x,Completed,10,,0,,\r\n\r\n`, NOW).hash).toBe(a);
    expect(portal('TLG1,25-12-2026 10:00:00,x,Completed,11,,0,,').hash).not.toBe(a);
  });

  it('refuses what is not a statement, an empty one and one that is too long', () => {
    expect(() => parseStatement('name,phone\nJane,0712', NOW)).toThrow(/does not look like/);
    expect(() => parseStatement('Receipt No.,Balance\nA,1', NOW)).toThrow(/Paid In/);
    expect(() => portal('TLH1,25-12-2026 10:00:00,x,Completed,,10,0,,')).toThrow(/no payments/i);
    expect(() => portal(...Array.from({ length: MAX_STATEMENT_LINES + 1 }, (_, i) => `TX${i},25-12-2026 10:00:00,x,Completed,10,,0,,`))).toThrow(/upload it in parts/);
  });
});

describe('Pull Transactions answers', () => {
  const t = { transactionId: 'yt1', trxDate: '2026-12-25T10:13:00Z', msisdn: 254712000111, transactiontype: 'c2b-pay-bill-debit', billreference: 'NP1', amount: '10.0', organizationname: 'X' };
  it('finds payments at any depth, letter case and inside a string', () => {
    const want = { code: 'YT1', amount: '10.0', time: t.trxDate, billReference: 'NP1', phone: '254712000111', type: 'c2b-pay-bill-debit' };
    expect(readPulled({ ResponseCode: '1000', Response: [[t]] })).toEqual([want]);
    expect(readPulled({ Transaction: JSON.stringify([[t]]) })).toEqual([want]);
    expect(readPulled({ data: { TransactionID: 'yt1', TrxDate: t.trxDate, MSISDN: 254712000111, TransactionType: t.transactiontype, BillReference: 'NP1', Amount: '10.0' } })).toEqual([want]);
    expect(readPulled({ ResponseCode: '1001', Transaction: '[[]]' })).toEqual([]);
  });
  it('moves a time that lies in the future back to Kenyan time', () => {
    expect(pulledTime('2026-12-31T10:00:00Z', NOW)).toEqual(new Date('2026-12-31T10:00:00Z'));
    expect(pulledTime('2026-12-31T14:30:00Z', NOW)).toEqual(new Date('2026-12-31T11:30:00Z'));
    expect(pulledTime('nonsense', NOW)).toBeNull();
  });
});
