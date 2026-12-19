import { PdfDocument, textWidth } from '../common/pdf';
import { disconnectReason } from './disconnect-reasons';
import { fmtBytes, fmtDuration, maskPhone } from './documents';

describe('disconnect reasons', () => {
  it('is empty for live sessions', () => expect(disconnectReason('Lost-Carrier', false)).toBeNull());
  it('speaks plainly', () => expect(disconnectReason('Lost-Carrier', true)).toBe('Signal lost'));
  it('never shows a raw or unknown code', () => {
    expect(disconnectReason('Weird-Cause-99', true)).toBe('Session ended');
    expect(disconnectReason(null, true)).toBe('Session ended');
  });
});

describe('document helpers', () => {
  it('masks phone numbers', () => expect(maskPhone('254712345678')).not.toContain('2345'));
  it('formats bytes and durations', () => {
    expect(fmtBytes(1536)).toMatch(/1\.5 KB/);
    expect(fmtDuration(3_725)).toMatch(/1h/);
  });
});

describe('PdfDocument', () => {
  it('writes a valid single-file PDF with an xref table and escaped text', () => {
    const doc = new PdfDocument({ title: 'Receipt (test)' });
    doc.text(40, 40, 'Paid KES 1,500 (M-Pesa) \\ done', { size: 12, bold: true });
    doc.addPage();
    doc.text(40, 40, 'Page two – ü', { size: 10 });
    const pdf = doc.toBuffer().toString('latin1');
    expect(pdf.startsWith('%PDF-1.')).toBe(true);
    expect(pdf.trimEnd().endsWith('%%EOF')).toBe(true);
    expect(pdf).toContain('/Count 2');
    expect(pdf).toContain('\\(M-Pesa\\)');
    const xref = Number(/startxref\s+(\d+)/.exec(pdf)![1]);
    expect(pdf.slice(xref, xref + 4)).toBe('xref');
  });

  it('measures Helvetica widths', () => {
    expect(textWidth('WWW', 10)).toBeGreaterThan(textWidth('iii', 10));
    expect(textWidth('abc', 10, true)).toBeGreaterThanOrEqual(textWidth('abc', 10));
  });
});
