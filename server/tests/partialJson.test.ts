// A string value read from a tool call's input while the model is still writing it.
import {describe, expect, test} from 'vitest';
import {partialString} from '../src/domain/partialJson.ts';

describe('partialString', () => {
  test.each<[string, string, string | null]>([
    ['nothing yet', '', null],
    ['the key not reached', '{"found": tr', null],
    ['the key, no value yet', '{"found": true, "text":', null],
    ['the value just opened', '{"found": true, "text": "', ''],
    ['part of the value', '{"found": true, "text": "By Oct 3', 'By Oct 3'],
    ['the whole value', '{"found":true,"text":"By Oct 31.","source_ids":[]}', 'By Oct 31.'],
    ['escapes', '{"text": "a \\"quote\\", a \\\\ and\\na line', 'a "quote", a \\ and\na line'],
    ['an escape cut off at the end', '{"text": "costs \\', 'costs '],
    ['a \\u escape', '{"text": "caf\\u00e9!', 'café!'],
    ['a \\u escape cut off', '{"text": "caf\\u00', 'caf'],
    ['a surrogate pair', '{"text": "ok \\ud83d\\ude00', 'ok 😀'],
    ['half a surrogate pair waits', '{"text": "ok \\ud83d', 'ok '],
    ['a key of the same name nested is not it', '{"emphasis": {"text": "no"}, "text": "yes', 'yes'],
    ['the same words in another value are not it', '{"owner": "\\"text\\": nope", "text": "yes', 'yes'],
    ['not a string', '{"text": 42', null],
    ['an array value', '{"text": ["a"', null],
  ])('%s', (_name, json, expected) => {
    expect(partialString(json, 'text')).toBe(expected);
  });
});
