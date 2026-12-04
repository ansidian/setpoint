// Looking again at a repeating Todoist task that moved on with no word why.
import {describe, expect, test} from 'vitest';
import {afterLook, foundMove, lookAgainDelay} from '../src/domain/repeatMoves.ts';

const S = 1000;
const NOW = new Date('2026-12-04T00:21:53.000Z');
const at = (ms: number) => new Date(NOW.getTime() + ms).toISOString();

describe('lookAgainDelay', () => {
  test.each<[number, number | null]>([
    // looks made since the one that found it, then: the delay to the next, or none
    [0, 5 * S],
    [1, 15 * S],
    [2, 45 * S],
    [3, null],
  ])('%i looks → %s', (looks, expected) => {
    expect(lookAgainDelay(looks)).toBe(expected);
  });
});

describe('afterLook', () => {
  const move = (looks: number, due: number) => ({task: 't', from: '2026-12-03', to: '2026-12-10', looks, due: at(due)});
  test.each<[string, ReturnType<typeof move>, boolean, ReturnType<typeof move> | null]>([
    // a move, whether this look explained it, then: the move still waiting, or none
    ['explained', move(0, 0), true, null],
    ['its look due: counted, next after 15 s', move(0, 0), false, move(1, 15 * S)],
    ['its second look: next after 45 s', move(1, -S), false, move(2, 45 * S)],
    ['its third look: dropped', move(2, 0), false, null],
    ['a sync before its look is due: not counted', move(1, 10 * S), false, move(1, 10 * S)],
    ['explained by a sync before its look is due', move(1, 10 * S), true, null],
  ])('%s', (_, given, explained, expected) => {
    const after = afterLook([given], () => explained, NOW);
    expect(after.moves).toEqual(expected ? [expected] : []);
    expect(after.next).toBe(expected?.due ?? null);
  });

  test('several moves each count their own looks; the next look is the earliest due', () => {
    const found = foundMove('a', '2026-12-03', '2026-12-10', NOW);
    expect(found).toEqual({task: 'a', from: '2026-12-03', to: '2026-12-10', looks: 0, due: at(5 * S)});
    const after = afterLook([{...move(1, 0), task: 'b'}, found], () => false, NOW);
    expect(after.moves.map(one => [one.task, one.looks])).toEqual([['b', 2], ['a', 0]]);
    expect(after.next).toBe(at(5 * S));
  });
});
