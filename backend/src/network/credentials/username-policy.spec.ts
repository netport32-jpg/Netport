import { patternProblems, renderPassword, renderUsername, siteCode } from './username-policy';

const facts = { seq: 42, accountNumber: 'ISP1042', phone: '254712345678', fullName: 'Grace Wanjiku', siteName: 'Kasarani' };
const fixed = (alphabet: string, n: number) => alphabet[0].repeat(n);
const policy = (pattern: string, extra = {}) => ({ pattern, prefix: 'KAS', passwordMode: 'alnum' as const, passwordLength: 8, ...extra });

describe('username policy', () => {
  it('renders every token', () => {
    expect(renderUsername(policy('{prefix}{seq:4}'), facts, fixed)).toBe('KAS0042');
    expect(renderUsername(policy('{phone}'), facts, fixed)).toBe('0712345678');
    expect(renderUsername(policy('{site_code}-{first_name}{random:3}'), facts, fixed)).toBe('KAS-graceaaa');
    expect(renderUsername(policy('{account}'), facts, fixed)).toBe('ISP1042');
    expect(renderUsername(policy('h{phone_last6}'), facts, fixed)).toBe('h345678');
  });

  it('validates patterns for the settings form', () => {
    expect(patternProblems('{prefix}{seq:4}')).toEqual([]);
    expect(patternProblems('{first_name}')).toEqual(['Include {seq}, {account}, {phone} or {random:n} so usernames are unique']);
    expect(patternProblems('{nope}{seq}')[0]).toMatch(/Unknown token/);
    expect(patternProblems('{random:1}')).toContain('{random:n} needs n between 2 and 12');
    expect(patternProblems('a b{seq}')).toContain('Only letters, numbers and . _ @ - outside tokens');
  });

  it('derives site codes', () => {
    expect(siteCode('Roysambu North Tower')).toBe('RNT');
    expect(siteCode('Kasarani')).toBe('KAS');
    expect(siteCode(null)).toBe('NP');
  });

  it('generates passwords by mode', () => {
    expect(renderPassword(policy('{seq}', { passwordMode: 'numeric', passwordLength: 6 }), 'u', fixed)).toBe('000000');
    expect(renderPassword(policy('{seq}', { passwordMode: 'same_as_username' }), 'KAS0042', fixed)).toBe('KAS0042');
    expect(renderPassword(policy('{seq}'), 'u', fixed)).toHaveLength(8);
  });
});
