import { inflateRawSync } from 'node:zlib';
import { buildZip, crc32 } from './zip';

describe('buildZip', () => {
  it('writes entries any zip reader can open', () => {
    const zip = buildZip([
      { name: 'README.txt', data: 'hello' },
      { name: 'customers.csv', data: '"id","name"\r\n"1","Wanjiru"' },
    ]);
    expect(zip.readUInt32LE(0)).toBe(0x04034b50);
    const end = zip.length - 22;
    expect(zip.readUInt32LE(end)).toBe(0x06054b50);
    expect(zip.readUInt16LE(end + 10)).toBe(2);
    // First entry: header, name, then the deflated bytes.
    const nameLen = zip.readUInt16LE(26);
    const packed = zip.readUInt32LE(18);
    const body = inflateRawSync(zip.subarray(30 + nameLen, 30 + nameLen + packed)).toString('utf8');
    expect(zip.subarray(30, 30 + nameLen).toString()).toBe('README.txt');
    expect(body).toBe('hello');
    expect(zip.readUInt32LE(14)).toBe(crc32(Buffer.from('hello')));
  });

  it('computes the standard CRC-32', () => {
    expect(crc32(Buffer.from('123456789'))).toBe(0xcbf43926);
  });
});
