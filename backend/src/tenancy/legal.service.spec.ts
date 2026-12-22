import { cleanLegalText } from './legal.service';

describe('cleanLegalText', () => {
  it('normalises line endings and trims', () => expect(cleanLegalText('  1. Payment\r\nPay on time.  \r\n')).toBe('1. Payment\nPay on time.'));
  it('drops control characters but keeps text that looks like HTML as text', () =>
    expect(cleanLegalText('a\u0000b <script>x</script>')).toBe('ab <script>x</script>'));
  it('collapses long runs of blank lines', () => expect(cleanLegalText('a\n\n\n\n\n\nb')).toBe('a\n\n\nb'));
  it('empty becomes null', () => {
    expect(cleanLegalText('   ')).toBeNull();
    expect(cleanLegalText(null)).toBeNull();
  });
});
