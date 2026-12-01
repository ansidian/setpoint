// A string value read from JSON that's still being written: a tool call's input as the model streams
// it, so Alfred's answer shows its words before the call closes.

const ESCAPES: Record<string, string> = {'"': '"', '\\': '\\', '/': '/', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t'};

/** Reads a JSON string from `start` (just after its opening quote): its text so far, and where it ended (-1 while open). An escape cut off at the end is left out. */
function readString(json: string, start: number): {text: string; end: number} {
  let text = '';
  for (let at = start; at < json.length; at += 1) {
    const char = json[at]!;
    if (char === '"') return {text, end: at + 1};
    if (char !== '\\') {
      text += char;
      continue;
    }
    const next = json[at + 1];
    if (next === undefined) return {text, end: -1};
    if (next === 'u') {
      const hex = json.slice(at + 2, at + 6);
      if (hex.length < 4) return {text, end: -1};
      const code = Number.parseInt(hex, 16);
      // A high surrogate waits for its low half, so half a character never shows.
      if (code >= 0xd800 && code <= 0xdbff) {
        const low = /^\\u([0-9a-fA-F]{4})/.exec(json.slice(at + 6));
        if (!low) {
          if (json.length - (at + 6) < 6) return {text, end: -1};
          at += 5;
          continue;
        }
        text += String.fromCharCode(code, Number.parseInt(low[1]!, 16));
        at += 11;
        continue;
      }
      if (Number.isFinite(code)) text += String.fromCharCode(code);
      at += 5;
      continue;
    }
    text += ESCAPES[next] ?? next;
    at += 1;
  }
  return {text, end: -1};
}

/**
 * The top-level `key`'s string value in a JSON object still being written, as far as it's written:
 * `{"found": true, "text": "By Oct 3` gives "By Oct 3" for `text`. Null until the value has begun,
 * or when it isn't a string.
 */
export function partialString(json: string, key: string): string | null {
  let depth = 0;
  let at = 0;
  // Whether the last string read at depth 1 was a key, waiting for its colon and value.
  let lastKey: string | null = null;
  let expectingValue = false;
  while (at < json.length) {
    const char = json[at]!;
    if (char === '"') {
      const read = readString(json, at + 1);
      if (depth === 1 && expectingValue) {
        if (lastKey === key) return read.text;
        expectingValue = false;
        lastKey = null;
      } else if (depth === 1) {
        lastKey = read.text;
      }
      if (read.end < 0) return null;
      at = read.end;
      continue;
    }
    if (char === '{' || char === '[') {
      if (depth === 1 && expectingValue && lastKey === key) return null;
      depth += 1;
      expectingValue = false;
    } else if (char === '}' || char === ']') {
      depth -= 1;
    } else if (char === ':' && depth === 1) {
      expectingValue = true;
    } else if (char === ',' && depth === 1) {
      expectingValue = false;
      lastKey = null;
    } else if (depth === 1 && expectingValue && !/\s/.test(char)) {
      // A number, true, false or null.
      if (lastKey === key) return null;
    }
    at += 1;
  }
  return null;
}
