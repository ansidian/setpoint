// The dev seed's clock, and what it does with a database that isn't empty: a reset starts it
// afresh but keeps the secrets stored in Settings (the dev Anthropic key among them).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import {describe, expect, onTestFinished, test} from 'vitest';
import {zoned} from '../src/dev/sample.ts';
import {seedFile} from '../src/dev/seedFile.ts';

describe('seeding', () => {
  test('the seed\'s clock is Pacific, across the DST change', () => {
    expect(zoned('2026-03-03', '09:41')).toBe('2026-03-03T17:41:00.000Z');
  });

  test('a database that isn\'t empty is refused, unless reset', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'setpoint-seed-'));
    onTestFinished(() => fs.rmSync(dir, {recursive: true, force: true}));
    const file = path.join(dir, 'setpoint.sqlite');
    seedFile(file);
    expect(() => seedFile(file)).toThrow(/isn't empty/);
    expect(seedFile(file, {reset: true}).emails).toBeGreaterThan(0);
  });

  test('a reset keeps the stored secrets and the key file that seals them', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'setpoint-seed-'));
    onTestFinished(() => fs.rmSync(dir, {recursive: true, force: true}));
    const file = path.join(dir, 'setpoint.sqlite');
    const keyFile = path.join(dir, 'setpoint.key');
    seedFile(file);
    fs.writeFileSync(keyFile, 'not-a-real-sealing-key');
    const sealed = {name: 'anthropic_api_key', ciphertext: 'v1:not-real-ciphertext', updated_at: '2026-10-07T16:12:10.000Z'};
    const before = new Database(file);
    before.prepare('INSERT INTO secrets (name, ciphertext, updated_at) VALUES (@name, @ciphertext, @updated_at)').run(sealed);
    before.close();

    seedFile(file, {reset: true});
    const after = new Database(file, {readonly: true});
    onTestFinished(() => {
      after.close();
    });
    expect(after.prepare('SELECT name, ciphertext, updated_at FROM secrets').all()).toEqual([sealed]);
    expect(fs.readFileSync(keyFile, 'utf8')).toBe('not-a-real-sealing-key');
  });
});
