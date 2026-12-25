import assert from 'node:assert/strict';
import { test } from 'node:test';
import { agree, commitment, newKeys, openSecret, sealSecret } from '../web/src/signal/handover';
import { newSecret } from '../web/src/signal/pairing';

test('both phones derive the same number and only the parent can open the secret', async () => {
  const [baby, parent, other] = await Promise.all([newKeys(), newKeys(), newKeys()]);
  const atBaby = await agree(baby, baby.publicKey, parent.publicKey);
  const atParent = await agree(parent, baby.publicKey, parent.publicKey);
  assert.match(atBaby.number, /^\d\d$/);
  assert.equal(atBaby.number, atParent.number);
  const secret = newSecret();
  const sealed = await sealSecret(atBaby, secret);
  assert.equal(await openSecret(atParent, sealed), secret);
  await assert.rejects(openSecret(await agree(other, baby.publicKey, other.publicKey), sealed));
  assert.equal(await commitment(baby.publicKey), await commitment(baby.publicKey));
  assert.notEqual(await commitment(baby.publicKey), await commitment(parent.publicKey));
});

test('a relay in the middle gets a different number on each phone almost always', async () => {
  let same = 0;
  for (let i = 0; i < 100; i++) {
    const [baby, parent, relay] = await Promise.all([newKeys(), newKeys(), newKeys()]);
    const atBaby = await agree(baby, baby.publicKey, relay.publicKey);
    const atParent = await agree(parent, relay.publicKey, parent.publicKey);
    if (atBaby.number === atParent.number) same++;
  }
  assert.ok(same < 10, `${same} of 100 matched`);
});

test('reflected and malformed keys are rejected', async () => {
  const keys = await newKeys();
  await assert.rejects(agree(keys, keys.publicKey, keys.publicKey));
  await assert.rejects(agree(keys, keys.publicKey, 'A'.repeat(87)));
  await assert.rejects(agree(keys, keys.publicKey, 'short'));
});
