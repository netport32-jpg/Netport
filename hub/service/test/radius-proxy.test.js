import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RadiusProxy } from '../src/radius-proxy.js';

const v = (value) => ({ value, do_xlat: false, op: ':=' });
const accept = (timeout = 7200) => ({ 'control:Cleartext-Password': v('s3cret-pass'), 'reply:Session-Timeout': v(timeout) });
const login = { 'User-Name': { type: 'string', value: ['alice'] }, 'NAS-IP-Address': { type: 'ipaddr', value: ['10.64.0.11'] } };
const acct = (kind, octets) => ({ ...login, 'Acct-Session-Id': { value: ['s1'] }, 'Acct-Status-Type': { value: [kind] }, 'Acct-Input-Octets': { value: [octets] } });

function setup(over = {}) {
  const s = { down: false, reply: [200, accept()], calls: [], clock: 1_000_000 };
  const fetchImpl = async (url, o) => {
    s.calls.push({ path: new URL(url).pathname, query: new URL(url).search, headers: o.headers, body: o.body && JSON.parse(o.body) });
    if (s.down) throw new Error('ECONNREFUSED');
    const [status, body] = s.reply;
    return new Response(status === 204 ? null : JSON.stringify(body), { status });
  };
  const p = new RadiusProxy({ apiUrl: 'https://api.test/', token: 't'.repeat(48), fetchImpl, now: () => s.clock, ...over });
  return { s, p };
}

test('logins the API accepted keep working while it is down, for no longer than they were valid', async () => {
  const { s, p } = setup();
  assert.equal((await p.authorize(login))[0], 200);
  s.down = true;
  s.clock += 600_000;
  const [status, body] = await p.authorize(login);
  assert.equal(status, 200);
  assert.equal(body['control:Cleartext-Password'].value, 's3cret-pass');
  assert.equal(body['reply:Session-Timeout'].value, 3600, 'capped so it is re-checked within the hour');
  s.clock += 6_000_000; // 6600 s in: 600 s of paid time left
  assert.equal((await p.authorize(login))[1]['reply:Session-Timeout'].value, 600);
  s.clock += 600_000;
  assert.equal((await p.authorize(login))[0], 503, 'the paid time is over');
});

test('an unknown user is not let in during an outage', async () => {
  const { s, p } = setup();
  s.down = true;
  assert.equal((await p.authorize(login))[0], 503);
});

test('a refusal or a forget removes the earlier acceptance', async () => {
  const { s, p } = setup();
  await p.authorize(login);
  s.reply = [200, { 'control:Auth-Type': v('Reject') }];
  await p.authorize(login);
  s.down = true;
  assert.equal((await p.authorize(login))[0], 503);

  const b = setup();
  await b.p.authorize(login);
  assert.equal(b.p.forget('10.64.0.11', 'alice'), true);
  b.s.down = true;
  assert.equal((await b.p.authorize(login))[0], 503);
});

test('the same username on another router is a different login', async () => {
  const { s, p } = setup();
  await p.authorize(login);
  s.down = true;
  assert.equal((await p.authorize({ ...login, 'NAS-IP-Address': '10.64.0.99' }))[0], 503);
});

test('an API error counts as down; a router it no longer knows does not', async () => {
  const { s, p } = setup();
  s.reply = [200, { 'control:FreeRADIUS-Client-Secret': v('abc') }];
  await p.client('10.64.0.11');
  s.reply = [500, {}];
  assert.equal((await p.client('10.64.0.11'))[0], 200);
  s.reply = [404, {}];
  assert.equal((await p.client('10.64.0.11'))[0], 404);
  s.down = true;
  assert.equal((await p.client('10.64.0.11'))[0], 503, 'a removed router is forgotten');
});

test('after three failures the API is left alone for five seconds, then tried again', async () => {
  const { s, p } = setup();
  await p.authorize(login);
  s.down = true;
  for (let i = 0; i < 10; i++) await p.authorize(login);
  assert.equal(s.calls.length, 4, '1 good + 3 failed; the rest answered from cache');
  assert.equal(p.apiUp, false);
  s.clock += 5_001;
  s.down = false;
  await p.authorize(login);
  assert.equal(p.apiUp, true);
});

test('accounting is kept during an outage and replayed with the time it happened', async () => {
  const { s, p } = setup();
  s.down = true;
  const t0 = s.clock;
  await p.accounting(acct('Start', 0));
  s.clock += 300_000;
  await p.accounting(acct('Interim-Update', 10));
  s.clock += 300_000;
  await p.accounting(acct('Interim-Update', 20));
  assert.equal(p.spool.size, 2, 'only the newest update is kept');
  s.clock += 300_000;
  assert.deepEqual(await p.accounting(acct('Stop', 30)), [204, {}]);
  assert.equal(p.spool.size, 2, 'the stop replaces the update');
  s.clock += 60_000;
  s.down = false;
  s.reply = [204, null];
  s.calls.length = 0;
  assert.equal(await p.flush(), 2);
  assert.deepEqual(s.calls.map((c) => [c.body['Acct-Status-Type'].value[0], c.headers['x-netport-event-time']]), [
    ['Start', new Date(t0).toISOString()],
    ['Stop', new Date(t0 + 900_000).toISOString()],
  ]);
  assert.equal(p.spool.size, 0);
});

test('session updates are gathered and sent in batches; a logout goes at once', async () => {
  const { s, p } = setup();
  s.reply = [200, {}];
  for (let i = 0; i < 450; i++) await p.accounting({ ...acct('Interim-Update', i), 'Acct-Session-Id': v(`s${i}`), 'Connect-Info': v('not needed') });
  assert.equal(s.calls.length, 0, 'nothing is sent packet by packet');
  await p.accounting({ ...acct('Stop', 900), 'Acct-Session-Id': v('s7') });
  assert.equal(s.calls.length, 1);
  assert.equal(await p.flush(), 449, 'the update of the session that ended is dropped');
  const batches = s.calls.slice(1).map((c) => c.body.events);
  assert.deepEqual(batches.map((b) => b.length), [200, 200, 49]);
  assert.equal(batches[0][0].attrs['Connect-Info'], undefined, 'only what the API reads is sent');
  assert.equal(p.spool.size, 0);

  await p.accounting(acct('Interim-Update', 10));
  s.reply = [404, {}];
  await p.flush();
  assert.equal(p.spool.size, 1, 'an API that refuses the batch loses nothing');
});

test('the cache survives a restart and is unreadable without the hub token', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'nphub-'));
  try {
    const file = join(dir, 'cache.bin');
    const a = setup({ file });
    await a.p.authorize(login);
    await a.p.save();
    assert.ok(!(await readFile(file)).includes('s3cret-pass'));
    const b = setup({ file });
    await b.p.load();
    b.s.down = true;
    assert.equal((await b.p.authorize(login))[0], 200);
    const c = setup({ file, token: 'x'.repeat(48) });
    await c.p.load();
    c.s.down = true;
    assert.equal((await c.p.authorize(login))[0], 503);
  } finally {
    await rm(dir, { recursive: true });
  }
});

// ---------- the proven tunnel address (NetPort-Tunnel-IP, written by our FreeRADIUS only)

const proven = (attrs, ip, claimed = ip) => ({ ...attrs, 'NAS-IP-Address': { type: 'ipaddr', value: [claimed] }, 'NetPort-Tunnel-IP': { type: 'ipaddr', value: [ip] } });

test('the proven address reaches NetPort on every path: login, usage, batch, kept usage and secret lookup', async () => {
  const { s, p } = setup();
  const sent = (body) => body['NetPort-Tunnel-IP']?.value?.[0] ?? body['NetPort-Tunnel-IP'];
  await p.authorize(proven(login, '10.64.0.11'));
  await p.accounting(proven(acct('Start', 0), '10.64.0.11'));
  assert.deepEqual(s.calls.map((c) => sent(c.body)), ['10.64.0.11', '10.64.0.11']);
  await p.accounting(proven(acct('Interim-Update', 5), '10.64.0.11'));
  s.calls.length = 0;
  s.reply = [200, {}];
  await p.flush();
  assert.equal(sent(s.calls[0].body.events[0].attrs), '10.64.0.11');
  s.down = true;
  await p.accounting(proven(acct('Stop', 9), '10.64.0.11'));
  Object.assign(s, { down: false, reply: [204, null] });
  s.calls.length = 0;
  await p.flush();
  assert.equal(sent(s.calls[0].body), '10.64.0.11');

  s.reply = [200, { 'control:FreeRADIUS-Client-Secret': v('abc') }];
  await p.client('10.64.0.11', '10.64.0.11');
  assert.equal(s.calls.at(-1).query, '?ip=10.64.0.11&proven=10.64.0.11');
  await p.client('10.64.0.11'); // FreeRADIUS not updated yet
  assert.equal(s.calls.at(-1).query, '?ip=10.64.0.11');
});

test('what the hub remembers belongs to the proven router, not to the address a router gives', async () => {
  const { s, p } = setup();
  await p.authorize(proven(login, '10.64.0.11'));
  s.reply = [200, {}];
  await p.accounting(proven(acct('Interim-Update', 50), '10.64.0.11'));
  // Another router names the first one: neither its usage nor its cached login is touched.
  await p.accounting(proven(acct('Interim-Update', 1), '10.64.0.12', '10.64.0.11'));
  await p.accounting(proven(acct('Stop', 1), '10.64.0.12', '10.64.0.11'));
  s.down = true;
  assert.equal((await p.authorize(proven(login, '10.64.0.12', '10.64.0.11')))[0], 503);
  assert.equal((await p.authorize(proven(login, '10.64.0.11')))[0], 200);
  Object.assign(s, { down: false });
  s.clock += 10_000;
  s.calls.length = 0;
  await p.flush();
  assert.deepEqual(s.calls[0].body.events.map((e) => [e.attrs['NetPort-Tunnel-IP'], e.attrs['Acct-Input-Octets']]), [['10.64.0.11', '50']]);
  assert.equal(p.forget('10.64.0.11', 'alice'), true, 'a suspend finds the login by the tunnel address NetPort knows');
});
