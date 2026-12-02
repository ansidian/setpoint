// When a check-in's glow plays (logic/checkInGlow.ts), as a table: the first time this device shows
// it, carrying on when it's drawn again mid-play, resting after, and never on one that couldn't run.
import {expect, test} from 'vitest';
import {GLOW_MS, glowFor} from '../src/logic/checkInGlow.ts';

test.each([
  ['shown for the first time: plays from the start', false, null, 5000, {play: true, into: 0}],
  ['drawn again mid-play: carries on', false, 5000, 5300, {play: true, into: 300}],
  ['drawn again after it played (a page change): rests lit', false, 5000, 5000 + GLOW_MS, {play: false}],
  ['couldn’t run: none', true, null, 5000, null],
  ['couldn’t run, drawn again: none', true, 5000, 9000, null],
] as const)('%s', (_, failed, started, now, how) => {
  expect(glowFor(failed, started, now)).toEqual(how);
});
