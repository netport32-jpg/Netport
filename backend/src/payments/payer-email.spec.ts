import { standInEmail, withPayerEmail } from './payer-email';

describe('payer email', () => {
  it('makes a stand-in from the account number and the ISP', () => {
    expect(standInEmail('ACC-1023', 'isp-name')).toBe('acc1023.ispname@pay.netport.co.ke');
    expect(standInEmail('1023', '')).toBe('1023@pay.netport.co.ke');
    expect(standInEmail('A'.repeat(50), 'b'.repeat(60)).split('@')[0]).toHaveLength(64);
  });

  it('uses the email we hold, and the stand-in when there is none', async () => {
    const send = jest.fn((e: string | null) => Promise.resolve(e));
    await expect(withPayerEmail(' jane@example.test ', 's@x.co', send)).resolves.toBe('jane@example.test');
    await expect(withPayerEmail('  ', 's@x.co', send)).resolves.toBe('s@x.co');
    await expect(withPayerEmail(null, null, send)).resolves.toBeNull();
  });

  it('tries once more with the stand-in only when the email was the problem', async () => {
    const bad = jest.fn((e: string) => (e === 's@x.co' ? Promise.resolve('ok') : Promise.reject(new Error('Invalid Email Address Passed'))));
    await expect(withPayerEmail('jane@wrong', 's@x.co', bad)).resolves.toBe('ok');
    const down = jest.fn(() => Promise.reject(new Error('Invalid key')));
    await expect(withPayerEmail('jane@example.test', 's@x.co', down)).rejects.toThrow('Invalid key');
    expect(down).toHaveBeenCalledTimes(1);
  });
});
