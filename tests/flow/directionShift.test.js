'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { directionShift, shiftAgreesWithPp } = require('../../research/flow/directionShift');

const B = (dirs) => dirs.map((d) => ({ dir: d }));

test('shift UP = down, up, up (two greens after a red)', () => {
  const r = directionShift(B(['down', 'up', 'up']));
  assert.ok(r && r.dir === 'up');
  assert.deepStrictEqual(r.bricks, ['down', 'up', 'up']);
});

test('shift DOWN = up, down, down (two reds after a green)', () => {
  const r = directionShift(B(['up', 'down', 'down']));
  assert.ok(r && r.dir === 'down');
  assert.deepStrictEqual(r.bricks, ['up', 'down', 'down']);
});

test('only the LAST three bricks matter', () => {
  assert.strictEqual(directionShift(B(['up', 'up', 'down', 'up', 'up'])).dir, 'up');
  assert.strictEqual(directionShift(B(['down', 'down', 'up', 'down', 'down'])).dir, 'down');
});

test('no shift: a steady trend, a single flip, or an alternating tail', () => {
  assert.strictEqual(directionShift(B(['up', 'up', 'up'])), null, 'all green = no turn');
  assert.strictEqual(directionShift(B(['down', 'down', 'down'])), null, 'all red = no turn');
  assert.strictEqual(directionShift(B(['down', 'down', 'up'])), null, 'only one green so far = not yet held');
  assert.strictEqual(directionShift(B(['up', 'up', 'down'])), null, 'only one red so far');
  assert.strictEqual(directionShift(B(['up', 'down', 'up'])), null, 'alternating = no held turn');
});

test('fewer than three bricks → null', () => {
  assert.strictEqual(directionShift(B(['up', 'up'])), null);
  assert.strictEqual(directionShift(B([])), null);
  assert.strictEqual(directionShift(null), null);
});

test('shiftAgreesWithPp: the turn must match the pp sign', () => {
  // USD on the card: shift up + pp +3.303 → agrees
  assert.strictEqual(shiftAgreesWithPp('up', 3.303), true);
  // NZD: shift down + pp -1.754 → agrees
  assert.strictEqual(shiftAgreesWithPp('down', -1.754), true);
  // JPY: shift down but pp still +0.822 → contradiction, dropped
  assert.strictEqual(shiftAgreesWithPp('down', 0.822), false);
  // up-turn while pp still negative → contradiction
  assert.strictEqual(shiftAgreesWithPp('up', -0.5), false);
  // null / non-finite / exactly zero never agree
  assert.strictEqual(shiftAgreesWithPp('up', null), false);
  assert.strictEqual(shiftAgreesWithPp('down', undefined), false);
  assert.strictEqual(shiftAgreesWithPp('up', NaN), false);
  assert.strictEqual(shiftAgreesWithPp('up', 0), false);
  assert.strictEqual(shiftAgreesWithPp('down', 0), false);
});

test('non-dir entries are ignored; a longer same-colour run before the turn still shifts', () => {
  // extra fields and a multi-brick down run before the two-green turn
  const blocks = [{ dir: 'down' }, { dir: 'down' }, { dir: 'down', kind: 'continuation' }, { dir: 'up', kind: 'reversal' }, { dir: 'up', kind: 'continuation' }];
  assert.strictEqual(directionShift(blocks).dir, 'up');
});
