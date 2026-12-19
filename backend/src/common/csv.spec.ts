import { csvRow, parseCsv } from './csv';

describe('csv', () => {
  it('parses quoted commas, escaped quotes and CRLF', () => {
    expect(parseCsv('phone,name,email\r\n"254712345678","Doe, Jane","a@b.co"\n0712345679,"Jo ""JJ""",\n')).toEqual([
      ['phone', 'name', 'email'],
      ['254712345678', 'Doe, Jane', 'a@b.co'],
      ['0712345679', 'Jo "JJ"', ''],
    ]);
  });

  it('writes cells that spreadsheets cannot turn into formulas', () => {
    expect(csvRow(['=SUM(A1)', 'plain', 3])).toBe(`"'=SUM(A1)","plain","3"`);
  });
});
