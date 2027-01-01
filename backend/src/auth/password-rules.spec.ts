import { createHash } from 'node:crypto';
import { env } from '../config/env';
import { addressKey } from './guesses.service';
import { assertGoodPassword, isCommonPassword } from './password-rules';

const answer = (body: string, status = 200) => jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(body, { status }));
const code = (p: Promise<void>) => p.then(() => 'ok', (e: { getResponse(): { error: string } }) => e.getResponse().error);

describe('new passwords', () => {
  beforeEach(() => (env.PASSWORD_LEAK_CHECK = true));
  afterEach(() => {
    env.PASSWORD_LEAK_CHECK = false;
    jest.restoreAllMocks();
  });
  const password = 'maji tamu sana leo';
  const hash = createHash('sha1').update(password).digest('hex').toUpperCase();

  it('sends only the first five characters of the hash', async () => {
    const f = answer('');
    expect(await code(assertGoodPassword(password, 15))).toBe('ok');
    expect(f).toHaveBeenCalledTimes(1);
    expect(f.mock.calls[0][0]).toBe(`https://api.pwnedpasswords.com/range/${hash.slice(0, 5)}`);
    expect(JSON.stringify(f.mock.calls[0])).not.toContain(hash.slice(5));
    expect(JSON.stringify(f.mock.calls[0])).not.toContain('maji');
  });

  it('refuses a leaked one, and ignores padding lines', async () => {
    answer(`0000000000000000000000000000000000A:3\r\n${hash.slice(5)}:12\r\n`);
    expect(await code(assertGoodPassword(password, 15))).toBe('PASSWORD_LEAKED');
    answer(`${hash.slice(5)}:0\r\n`);
    expect(await code(assertGoodPassword(password, 15))).toBe('ok');
  });

  it('carries on with the built-in list when the service is down', async () => {
    jest.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('offline'));
    expect(await code(assertGoodPassword(password, 15))).toBe('ok');
    expect(await code(assertGoodPassword('Nairobi2026!!!!', 15))).toBe('PASSWORD_LEAKED');
    answer('busy', 503);
    expect(await code(assertGoodPassword(password, 15))).toBe('ok');
    expect(await code(assertGoodPassword('short one', 15))).toBe('PASSWORD_TOO_SHORT');
  });

  it('knows common passwords, not plain words put together', () => {
    for (const p of ['Password2026!', 'P@ssw0rd123', 'safaricom12345', 'aaaaaaaaaa1', '1234567890', 'qwertyuiop', 'nairobinairobi1', 'Kenya@2027kenya']) expect([p, isCommonPassword(p)]).toEqual([p, true]);
    for (const p of ['maji tamu sana leo', 'Correct-Horse-Battery-9', 'kikombe-samaki-dirisha', 'Shop-Wifi-Sales-2026']) expect([p, isCommonPassword(p)]).toEqual([p, false]);
  });
});

it('counts one home as one address', () => {
  expect(addressKey('::ffff:102.0.3.4')).toBe('102.0.3.4');
  expect(addressKey('2c0f:fe38:1:2:aaaa::1')).toBe(addressKey('2c0f:fe38:0001:2:bbbb:1:2:3'));
  expect(addressKey('2c0f:fe38:1:3::1')).not.toBe(addressKey('2c0f:fe38:1:2::1'));
  expect(addressKey('2c0f::1')).toBe('2c0f:0:0:0::/64');
  expect(addressKey(undefined)).toBe('unknown');
});
