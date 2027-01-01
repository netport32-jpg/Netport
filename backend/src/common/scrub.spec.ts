import { scrubText } from './scrub';

describe('scrubText', () => {
  it.each([
    ['call +254 712 345 678 or 0112345678 or 254712345678', 'call [phone] or [phone] or [phone]'],
    ['receipt TLV8H2K9QX repeated', 'receipt [code] repeated'],
    ['mail jane@isp.test now', 'mail [email] now'],
    ['Authorization: Bearer abc.def-123', 'Authorization: Bearer [removed]'],
    ['password=hunter2&x=1', 'password=[removed]&x=1'],
    ['{"apiKey":"abc 123","n":1}', '{"apiKey":"[removed]","n":1}'],
    ['connect redis://u:p4ss@host:6379', 'connect redis://[removed]@host:6379'],
    ['key sk_live_0123456789abcdef0123', 'key [token]'], // security-check: a made-up key for this test
    ['Key (phone)=(Jane) already exists', 'Key (phone)=([removed]) already exists'],
    ['Failed query: update t set a = $1\nparams: Jane,secret', 'Failed query: update t set a = $1\nparams: [removed]'],
  ])('%s', (from, to) => expect(scrubText(from)).toBe(to));

  it('keeps what a person needs to find the fault', () => {
    const useful = 'job 5f0c9a52-7a51-4c5e-9f1b-0a4a8a3a9d11 failed after 5 tries: connect ECONNREFUSED 10.0.0.5:5432 at processSmsJob (dist/messaging/messaging.service.js:210:15)';
    expect(scrubText(useful)).toBe(useful);
  });
});
