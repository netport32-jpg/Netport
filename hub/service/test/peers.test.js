import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Peers } from '../src/peers.js';

const key = (n) => String(n).padStart(43, 'K') + '=';
const ip = (n) => `10.64.${Math.floor(n / 250)}.${(n % 250) + 1}`;
const peer = (n) => ({ publicKey: key(n), tunnelIp: ip(n) });
const range = (from, to) => Array.from({ length: to - from }, (_, i) => from + i);

/** A WireGuard interface in memory, answering like `wg show` / `wg set`. */
function hub(start = []) {
  const wg = new Map(start.map((p) => [p.publicKey, `${p.tunnelIp}/32`]));
  const shakes = new Map();
  const s = { clock: 1_800_000_000_000, saves: 0, wg, shakes };
  const peers = new Peers({
    cidr: '10.64.0.0/16',
    now: () => s.clock,
    save: async () => void s.saves++,
    wg: async (a) => {
      if (a[0] === 'allowed-ips') return [...wg].map(([k, v]) => `${k}\t${v || '(none)'}`).join('\n') + '\n';
      if (a[0] === 'latest-handshakes') return [...wg.keys()].map((k) => `${k}\t${shakes.get(k) ?? 0}`).join('\n') + '\n';
      if (a[2] === 'remove') wg.delete(a[1]);
      else {
        for (const [k, v] of wg) if (a[3] && v === a[3]) wg.set(k, ''); // an address belongs to one key
        wg.set(a[1], a[3]);
      }
      return '';
    },
  });
  return { s, peers, has: (n) => wg.has(key(n)) };
}
let v = 100;
const list = (nums, over = {}) => ({ peers: nums.map(peer), list: { version: ++v, part: 0, parts: 1, total: nums.length }, ...over });

test('a list from an older NetPort (no version) adds what is missing and removes nothing', async () => {
  const h = hub([peer(1), peer(2)]);
  assert.deepEqual(await h.peers.sync({ peers: [peer(2), peer(3)] }), [200, { ok: true, added: 1 }]);
  assert.deepEqual([h.has(1), h.has(2), h.has(3)], [true, true, true]);
});

test('a hub that was off drops a cancelled key when it gets the whole list', async () => {
  const h = hub([peer(1), peer(2)]);
  const [, r] = await h.peers.sync(list([1], { cancelled: [key(2)] }));
  assert.deepEqual(r.removed, [peer(2)]);
  assert.deepEqual([h.has(1), h.has(2)], [true, false]);
});

test('unknown keys are only reported until removal is switched on', async () => {
  const h = hub(range(0, 100).map(peer));
  const [, r] = await h.peers.sync(list(range(0, 99)));
  assert.deepEqual([r.removed, r.unknown], [[], [peer(99)]]);
  assert.equal(h.has(99), true);
  const [, on] = await h.peers.sync(list(range(0, 99), { removeUnknown: true }));
  assert.deepEqual([on.removed, on.unknown], [[peer(99)], []]);
});

test('a list that would remove more than 5% waits until a person confirmed those keys', async () => {
  const h = hub(range(0, 100).map(peer));
  const five = await hub(range(0, 100).map(peer)).peers.sync(list(range(0, 95), { removeUnknown: true }));
  assert.equal(five[1].removed.length, 5, 'exactly 5% is allowed');
  const [, r] = await h.peers.sync(list(range(0, 94), { removeUnknown: true }));
  assert.deepEqual([r.removed.length, r.unknown.length], [0, 6]);
  const [, some] = await h.peers.sync(list(range(0, 94), { removeUnknown: true, confirmed: range(94, 99).map(key) }));
  assert.deepEqual([some.removed.length, some.unknown.length], [0, 6], 'one key was not confirmed');
  const [, all] = await h.peers.sync(list(range(0, 94), { removeUnknown: true, confirmed: range(94, 100).map(key) }));
  assert.equal(all.removed.length, 6);
});

test('confirmed keys go even while automatic removal is off; other unknown keys stay', async () => {
  const h = hub(range(0, 100).map(peer));
  const [, r] = await h.peers.sync(list(range(0, 99), { removeUnknown: false, confirmed: [key(99)] }));
  assert.deepEqual([r.removed, r.unknown], [[peer(99)], []]);
  const [, other] = await h.peers.sync(list(range(0, 98), { removeUnknown: false, confirmed: [key(99)], version: 2 }));
  assert.deepEqual([other.removed, other.unknown], [[], [peer(98)]]);
});

test('an empty list removes nothing', async () => {
  const h = hub([peer(1), peer(2)]);
  const [, r] = await h.peers.sync(list([], { removeUnknown: true }));
  assert.deepEqual([r.removed, r.unknown.length, h.s.wg.size], [[], 2, 2]);
});

test('a part, or parts that do not add up, are never read as the whole list', async () => {
  const h = hub(range(0, 100).map(peer));
  const part = (version, n, nums, total) => ({ peers: nums.map(peer), list: { version, part: n, parts: 2, total }, removeUnknown: true, cancelled: [key(99)] });
  v += 10;
  assert.deepEqual((await h.peers.sync(part(v, 0, range(0, 50), 99)))[1], { ok: true, added: 0 });
  assert.equal(h.s.wg.size, 100);
  // The second part belongs to a newer list: the first one is not used for it.
  assert.equal((await h.peers.sync(part(v + 1, 1, range(50, 99), 99)))[1].complete, undefined);
  assert.equal(h.s.wg.size, 100);
  const [, done] = await h.peers.sync(part(v + 1, 0, range(0, 50), 99));
  assert.deepEqual([done.complete, done.removed.length, h.s.wg.size], [true, 1, 99]);
  await h.peers.sync(part(v + 2, 0, range(0, 40), 99));
  assert.equal((await h.peers.sync(part(v + 2, 1, range(50, 99), 99)))[1].complete, undefined, 'ten routers are missing');
  assert.equal(h.s.wg.size, 99);
  assert.equal((await h.peers.sync(part(v, 0, range(0, 50), 99)))[0], 409, 'an older list is refused');
  v += 2;
});

test('a router that registers while a list is under way is kept', async () => {
  const h = hub(range(0, 40).map(peer));
  await h.peers.add(peer(77));
  await h.peers.probe({ publicKey: key(78) });
  const [, r] = await h.peers.sync(list(range(0, 40), { removeUnknown: true }));
  assert.deepEqual([r.removed, r.unknown, h.has(77), h.has(78)], [[], [], true, true]);
  h.s.clock += 16 * 60_000;
  const [, later] = await h.peers.sync(list(range(0, 40), { removeUnknown: true, probes: [key(78)] }));
  assert.deepEqual(later.removed, [peer(77)]);
  assert.equal(h.has(78), true, 'NetPort is still waiting for this key');
});

test('a key waiting for proof has no address and takes nothing from the router in use', async () => {
  const h = hub([peer(1)]);
  await h.peers.probe({ publicKey: key(9) });
  assert.equal(h.s.wg.get(key(1)), `${ip(1)}/32`);
  h.s.shakes.set(key(9), 1_800_000_000);
  const [, r] = await h.peers.report();
  assert.deepEqual(r.peers, [
    { ...peer(1), handshakeAt: null },
    { publicKey: key(9), tunnelIp: null, handshakeAt: new Date(1_800_000_000_000).toISOString() },
  ]);
  // Probing a key that is in use changes nothing.
  await h.peers.probe({ publicKey: key(1) });
  assert.equal(h.s.wg.get(key(1)), `${ip(1)}/32`);
  // Proven: it takes over the address and the old key goes.
  await h.peers.add({ publicKey: key(9), tunnelIp: ip(1) });
  assert.deepEqual([...h.s.wg], [[key(9), `${ip(1)}/32`]]);
});

test('bad input is refused', async () => {
  const h = hub([peer(1)]);
  for (const b of [{}, { peers: 'x' }, { peers: [{ publicKey: 'x', tunnelIp: '10.64.0.1' }] }, { peers: [{ publicKey: key(1), tunnelIp: '10.9.0.1' }] }, { peers: [], list: { version: 1 } }]) assert.equal((await h.peers.sync(b))[0], 400);
  assert.equal((await h.peers.add({ publicKey: key(1), tunnelIp: '8.8.8.8' }))[0], 400);
  assert.equal((await h.peers.probe({ publicKey: '--help' }))[0], 400);
  assert.equal(h.s.wg.size, 1);
});
