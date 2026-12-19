import { createHash } from 'node:crypto';
import { chapResponse, isHexBytes, isMacUsername } from './chap';

describe('hotspot login helpers', () => {
  it('matches the MikroTik login.html hexMD5(chap-id + password + chap-challenge)', () => {
    // RouterOS writes these as octal escapes, e.g. "\\375" and "\\123\\001..."; the page sends their bytes as hex.
    const id = Buffer.from([0o375]);
    const challenge = Buffer.from([0o123, 0o1, 0o377, 0o10]);
    const expected = createHash('md5').update(Buffer.concat([id, Buffer.from('AA:BB:CC:DD:EE:FF'), challenge])).digest('hex');
    expect(chapResponse(id.toString('hex'), 'AA:BB:CC:DD:EE:FF', challenge.toString('hex'))).toBe(expected);
  });

  it('recognises MAC usernames and validates hex input', () => {
    expect(isMacUsername('AA:BB:CC:DD:EE:0F')).toBe(true);
    expect(isMacUsername('aa-bb-cc-dd-ee-0f')).toBe(true);
    expect(isMacUsername('H10234')).toBe(false);
    expect(isHexBytes('fd', 1)).toBe(true);
    expect(isHexBytes('fdz1', 4)).toBe(false);
    expect(isHexBytes('00'.repeat(40), 32)).toBe(false);
  });
});
