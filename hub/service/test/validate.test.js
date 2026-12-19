import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inTunnel, isRateLimit, isRestPath, isSecret, isWgKey, radiusString } from '../src/validate.js';

test('relay targets must be inside the tunnel range (SSRF guard)', () => {
  assert.equal(inTunnel('10.64.3.7', '10.64.0.0/16'), true);
  for (const bad of ['10.65.0.1', '169.254.169.254', '127.0.0.1', 'localhost', '10.64.0.1.evil', '']) {
    assert.equal(inTunnel(bad, '10.64.0.0/16'), false, bad);
  }
});

test('RADIUS usernames cannot inject extra attributes', () => {
  assert.equal(radiusString('alice'), '"alice"');
  assert.equal(radiusString('a"b\\c'), '"a\\"b\\\\c"');
  assert.equal(radiusString('x\nFramed-IP-Address = 1.2.3.4'), null);
  assert.equal(radiusString(''), null);
});

test('only RouterOS REST paths are relayed', () => {
  assert.equal(isRestPath('/rest/ppp/secret'), true);
  assert.equal(isRestPath('/rest/ppp/secret?name=bob'), true);
  assert.equal(isRestPath('/rest/../../etc'), false);
  assert.equal(isRestPath('/hub/peers'), false);
  assert.equal(isRestPath('//evil.com/rest'), false);
});

test('keys and secrets are strictly shaped', () => {
  assert.equal(isWgKey('A'.repeat(43) + '='), true);
  assert.equal(isWgKey('not a key'), false);
  assert.equal(isSecret('Abc123Abc123Abc123'), true);
  assert.equal(isSecret('-rf /'), false);
});

test('CoA rate limits are strictly shaped (no attribute injection)', () => {
  for (const ok of ['10M/10M', '5M/10M 8M/20M 3750k/7500k 16/16', '512k/1M']) assert.equal(isRateLimit(ok), true, ok);
  for (const bad of ['10M/10M"\nFramed-IP-Address = 1.2.3.4', '', '10M', 'x/y', '10M/10M  5M/5M']) assert.equal(isRateLimit(bad), false, bad);
});
