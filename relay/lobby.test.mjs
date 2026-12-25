import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { WebSocket } from 'ws';
import { createRelay } from './server.mjs';

const HOME = '203.0.113.5';
const NEIGHBOR = '203.0.113.6';

async function setup(t, options) {
  const relay = createRelay({ trustProxy: true, ...options });
  relay.server.listen(0, '127.0.0.1');
  await once(relay.server, 'listening');
  t.after(() => relay.close());
  const url = `ws://127.0.0.1:${relay.server.address().port}/relay`;
  return async (role, address = HOME) => {
    const ws = new WebSocket(url, { origin: 'http://localhost:5173', headers: { 'X-Real-IP': address } });
    const inbox = [];
    const waiting = [];
    ws.on('message', (data, binary) => {
      const message = binary ? data : JSON.parse(data.toString());
      const next = waiting.shift();
      if (next) next(message);
      else inbox.push(message);
    });
    await once(ws, 'open');
    ws.send(JSON.stringify({ lobby: role }));
    return {
      ws,
      inbox,
      next: () => inbox.length ? Promise.resolve(inbox.shift()) : new Promise((resolve) => waiting.push(resolve)),
      say: (message) => ws.send(JSON.stringify(message)),
    };
  };
}

test('a parent sees only baby phones behind its own address, as they come and go', async (t) => {
  const open = await setup(t);
  const parent = await open('parent');
  const neighbor = await open('parent', NEIGHBOR);
  assert.deepEqual(await parent.next(), { type: 'nearby', babies: [] });
  assert.deepEqual(await neighbor.next(), { type: 'nearby', babies: [] });
  const baby = await open('baby');
  assert.match((await baby.next()).code, /^\d{4}$/);
  const { babies } = await parent.next();
  assert.equal(babies.length, 1);
  // Knowing another home's identifier does not make its baby phone reachable.
  neighbor.say({ ask: babies[0] });
  assert.deepEqual(await neighbor.next(), { type: 'gone' });
  baby.ws.close();
  assert.deepEqual(await parent.next(), { type: 'nearby', babies: [] });
  assert.equal(neighbor.inbox.length, 0);
});

test('linked phones exchange opaque bytes with only each other, one parent at a time', async (t) => {
  const open = await setup(t);
  const baby = await open('baby');
  await baby.next();
  const parent = await open('parent');
  const other = await open('parent');
  const [id] = (await parent.next()).babies;
  await other.next();
  parent.say({ ask: id });
  assert.deepEqual(await parent.next(), { type: 'linked' });
  assert.deepEqual(await baby.next(), { type: 'linked' });
  other.say({ ask: id });
  assert.deepEqual(await other.next(), { type: 'busy' });
  const payload = Buffer.from([0, 255, 7]);
  other.ws.send(payload); // Not linked, so it goes nowhere.
  baby.ws.send(payload);
  assert.deepEqual(await parent.next(), payload);
  assert.equal(baby.inbox.length, 0);
  baby.say({ cancel: true });
  assert.deepEqual(await parent.next(), { type: 'ended' });
  assert.deepEqual(await baby.next(), { type: 'ended' });
  other.say({ ask: id });
  assert.deepEqual(await other.next(), { type: 'linked' });
  await baby.next();
  other.ws.close();
  assert.deepEqual(await baby.next(), { type: 'ended' });
});

test('a code reaches a phone that looks remote, and guessing is limited per source', async (t) => {
  const open = await setup(t, { maxAsksPerSource: 3 });
  const baby = await open('baby');
  const { code } = await baby.next();
  const wrong = code === '0000' ? '0001' : '0000';
  const guesser = await open('parent', NEIGHBOR);
  await guesser.next();
  for (let i = 0; i < 3; i++) {
    guesser.say({ ask: wrong });
    assert.deepEqual(await guesser.next(), { type: 'gone' });
  }
  const second = await open('parent', NEIGHBOR); // Reconnecting does not reset the limit.
  await second.next();
  second.say({ ask: code });
  assert.deepEqual(await second.next(), { type: 'slow-down' });
  const mobile = await open('parent', '2001:db8::1');
  await mobile.next();
  mobile.say({ ask: code });
  assert.deepEqual(await mobile.next(), { type: 'linked' });
});

test('lobby entries, messages and unanswered requests are bounded', async (t) => {
  const open = await setup(t, { maxBabiesPerSource: 1, linkTimeoutMs: 50 });
  const baby = await open('baby');
  await baby.next();
  const extra = await open('baby');
  assert.equal((await once(extra.ws, 'close'))[0], 1013);
  const parent = await open('parent');
  parent.say({ ask: (await parent.next()).babies[0] });
  assert.deepEqual(await parent.next(), { type: 'linked' });
  assert.deepEqual(await parent.next(), { type: 'ended' });
  for (const bad of ['not json', 'null', '{"ask":["1234"]}', '{"join":"x"}', Buffer.alloc(513)]) {
    const socket = await open('parent');
    socket.ws.send(bad);
    assert.equal((await once(socket.ws, 'close'))[0], 1008);
  }
  baby.say({ ask: '1234' }); // Baby phones never start an introduction.
  assert.equal((await once(baby.ws, 'close'))[0], 1008);
});
