import assert from 'node:assert/strict';
import { test } from 'node:test';
import { routerReply } from '../src/radclient.js';

// Output of radclient 3.2.1 (the version in this image) with the flags the hub uses.
const sent = (kind) => `Sent ${kind}-Request Id 212 from 0.0.0.0:49201 to 10.64.0.11:3799 length 23\n`;
const got = (what) => `Received ${what} Id 212 from 10.64.0.11:3799 to 0.0.0.0:49201 length 20\n`;

for (const kind of ['Disconnect', 'CoA']) {
  test(`${kind}: an ACK, a NAK and silence are three different answers`, () => {
    assert.deepEqual(routerReply(sent(kind) + got(`${kind}-ACK`)), { acked: true, answered: true });
    assert.deepEqual(routerReply(sent(kind) + got(`${kind}-NAK`)), { acked: false, answered: true });
    assert.deepEqual(routerReply(sent(kind)), { acked: false, answered: false });
    assert.deepEqual(routerReply(sent(kind) + sent(kind) + '(0) No reply from server for ID 212 socket 3\n'), { acked: false, answered: false });
  });
}

test('only a received packet counts, not text that names one', () => {
  assert.deepEqual(routerReply(`${sent('CoA')}\tUser-Name = "Received CoA-ACK Id 1"\n`), { acked: false, answered: false });
  assert.deepEqual(routerReply(''), { acked: false, answered: false });
});
