'use strict';

/**
 * Direction-SHIFT detector on a currency's Renko bricks (the 8-Index Compare index Renko).
 *
 * A "shift" is the moment the newest TWO confirmed bricks have flipped against the brick before them —
 * i.e. the last three confirmed bricks read:
 *   SHIFT UP   = DOWN, UP, UP     (current + previous are green after a red) → the currency has turned up
 *   SHIFT DOWN = UP, DOWN, DOWN   (current + previous are red after a green) → the currency has turned down
 * The two same-colour bricks after the opposite one = a confirmed reversal (green/red flip, 2-step in Renko)
 * that has then been held by a follow-through brick, so it is a turn that has already carried, not a 1-brick
 * wobble. This is a standalone read of each currency's Renko colour sequence — it does not touch or depend
 * on the pair setup, the daily/H4 BoS gates, speed, or the ranking.
 *
 * Only CONFIRMED bricks count (the forming/partial brick is not a completed bar). `blocks` is the ascending
 * confirmed-brick array (runBlocks().blocks), each at least { dir:'up'|'down' }. Consecutive same-colour
 * entries from a multi-level jump are fine — they are still the colour sequence.
 *
 * Returns { dir:'up'|'down', bricks:[third,second,last] } or null when there is no shift / < 3 bricks.
 */
function directionShift(blocks) {
  const b = (blocks || []).filter((x) => x && (x.dir === 'up' || x.dir === 'down'));
  if (b.length < 3) return null;
  const last = b[b.length - 1].dir, prev = b[b.length - 2].dir, before = b[b.length - 3].dir;
  if (last === 'up' && prev === 'up' && before === 'down') return { dir: 'up', bricks: [before, prev, last] };
  if (last === 'down' && prev === 'down' && before === 'up') return { dir: 'down', bricks: [before, prev, last] };
  return null;
}

module.exports = { directionShift };
