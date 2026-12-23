import { inBlock, intToIp, ipToInt, nextFree, overlaps, parseCidr } from './ipam';

describe('ipam helpers', () => {
  it('reads and writes addresses', () => {
    expect(ipToInt('10.0.0.1')).toBe(167772161);
    expect(intToIp(167772161)).toBe('10.0.0.1');
    expect(ipToInt('256.0.0.1')).toBeNull();
    expect(ipToInt('10.0.0')).toBeNull();
    expect(ipToInt('01.2.3.4')).toBeNull();
  });
  it('normalises a block and counts usable hosts', () => {
    const b = parseCidr('41.90.12.7/26')!;
    expect(b.cidr).toBe('41.90.12.0/26');
    expect(b.size).toBe(62);
    expect(intToIp(b.firstHost)).toBe('41.90.12.1');
    expect(intToIp(b.lastHost)).toBe('41.90.12.62');
    expect(parseCidr('10.0.0.0/8')).toBeNull();
    expect(parseCidr('10.0.0.0/31')).toBeNull();
  });
  it('finds overlaps, membership and the next free address', () => {
    const a = parseCidr('10.0.0.0/24')!;
    const b = parseCidr('10.0.0.128/25')!;
    const c = parseCidr('10.0.1.0/24')!;
    expect(overlaps(a, b)).toBe(true);
    expect(overlaps(a, c)).toBe(false);
    expect(inBlock(a, ipToInt('10.0.0.255')!)).toBe(false);
    const small = parseCidr('10.9.9.0/30')!;
    expect(intToIp(nextFree(small, new Set([ipToInt('10.9.9.1')!]))!)).toBe('10.9.9.2');
    expect(nextFree(small, new Set([ipToInt('10.9.9.1')!, ipToInt('10.9.9.2')!]))).toBeNull();
  });
});
