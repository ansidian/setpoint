// What a page does about a newer release, as a table (logic/release.ts).
import {describe, expect, test} from 'vitest';
import {releaseMove} from '../src/logic/release.ts';
import type {ReleaseMove, ReleaseState} from '../src/logic/release.ts';

const stale: ReleaseState = {own: 'aaaa', server: 'bbbb', offline: false, hidden: false, underway: false, tried: null};

describe('a page and the server\'s release', () => {
  test.each<[string, Partial<ReleaseState>, ReleaseMove]>([
    ['the same build', {server: 'aaaa', hidden: true}, 'none'],
    ['in use', {}, 'offer'],
    ['in the background', {hidden: true}, 'reload'],
    ['in the background with something underway', {hidden: true, underway: true}, 'offer'],
    ['in the background, already reloaded for this build', {hidden: true, tried: 'bbbb'}, 'offer'],
    ['in the background, reloaded for an earlier build', {hidden: true, tried: 'cccc'}, 'reload'],
    ['offline', {offline: true}, 'none'],
    ['offline in the background', {offline: true, hidden: true}, 'none'],
    ['a page with no build (Vite)', {own: null, hidden: true}, 'none'],
    ['a server that names none', {server: null, hidden: true}, 'none'],
  ])('%s', (_name, state, move) => {
    expect(releaseMove({...stale, ...state})).toBe(move);
  });
});
