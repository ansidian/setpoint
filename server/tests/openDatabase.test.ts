import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import Database from 'better-sqlite3';
import {drizzle} from 'drizzle-orm/better-sqlite3';
import {migrate} from 'drizzle-orm/better-sqlite3/migrator';
import {afterEach, expect, onTestFinished, test} from 'vitest';
import {openDatabase, openImage} from '../src/db/open.ts';
import {searchBody} from '../src/domain/searchBody.ts';

const before = process.env.SQLITE_TMPDIR;
afterEach(() => {
  if (before === undefined) delete process.env.SQLITE_TMPDIR;
  else process.env.SQLITE_TMPDIR = before;
});

test('a copy of an image holds what the database held, connects the same way and writes only to itself', () => {
  const original = openDatabase(':memory:');
  original.sqlite.exec('CREATE TABLE parents (id INTEGER PRIMARY KEY); CREATE TABLE children (parent INTEGER REFERENCES parents(id));');
  const image = original.sqlite.serialize();
  original.sqlite.close();

  const one = openImage(image);
  const two = openImage(image);
  try {
    one.sqlite.prepare('INSERT INTO parents DEFAULT VALUES').run();
    expect(one.sqlite.prepare('SELECT count(*) AS rows FROM parents').get()).toEqual({rows: 1});
    expect(two.sqlite.prepare('SELECT count(*) AS rows FROM parents').get()).toEqual({rows: 0});
    expect(two.sqlite.prepare('SELECT count(*) AS rows FROM __drizzle_migrations').get()).not.toEqual({rows: 0});
    expect(() => one.sqlite.prepare('INSERT INTO children VALUES (99)').run()).toThrow(/FOREIGN KEY/);
    expect(one.sqlite.prepare('SELECT search_body_of(\'words\') AS body').get()).toEqual({body: 'words'});
  } finally {
    one.sqlite.close();
    two.sqlite.close();
  }
});

test('a large migration\'s temporary data sits beside the database, not in a small /tmp', () => {
  delete process.env.SQLITE_TMPDIR;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'setpoint-open-'));
  try {
    const {sqlite} = openDatabase(path.join(dir, 'setpoint.sqlite'));
    sqlite.close();
    expect(process.env.SQLITE_TMPDIR).toBe(dir);
  } finally {
    fs.rmSync(dir, {recursive: true, force: true});
  }
});

test('a temporary directory the host chose stays', () => {
  process.env.SQLITE_TMPDIR = '/chosen';
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'setpoint-open-'));
  try {
    openDatabase(path.join(dir, 'setpoint.sqlite')).sqlite.close();
    expect(process.env.SQLITE_TMPDIR).toBe('/chosen');
  } finally {
    fs.rmSync(dir, {recursive: true, force: true});
  }
});

test('once migrations ran, the write-ahead log they filled is emptied while the database stays open', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'setpoint-open-'));
  const file = path.join(dir, 'setpoint.sqlite');
  try {
    const {sqlite} = openDatabase(file);
    try {
      expect(fs.statSync(`${file}-wal`).size).toBe(0);
      expect(sqlite.prepare('SELECT count(*) AS rows FROM __drizzle_migrations').get()).not.toEqual({rows: 0});
    } finally {
      sqlite.close();
    }
  } finally {
    fs.rmSync(dir, {recursive: true, force: true});
  }
});

// A database migrated as far as `before` (its tag), in a file, as one an older build left.
function migratedBefore(before: string) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'setpoint-open-'));
  onTestFinished(() => fs.rmSync(dir, {recursive: true, force: true}));
  const folder = path.join(dir, 'drizzle');
  fs.cpSync(fileURLToPath(new URL('../drizzle', import.meta.url)), folder, {recursive: true});
  const journal = JSON.parse(fs.readFileSync(path.join(folder, 'meta/_journal.json'), 'utf8')) as {entries: {tag: string}[]};
  journal.entries = journal.entries.filter(entry => entry.tag < before);
  fs.writeFileSync(path.join(folder, 'meta/_journal.json'), JSON.stringify(journal));
  const file = path.join(dir, 'setpoint.sqlite');
  const sqlite = new Database(file);
  sqlite.pragma('foreign_keys = ON');
  sqlite.function('search_body_of', {deterministic: true}, body => searchBody(String(body)));
  migrate(drizzle(sqlite), {migrationsFolder: folder});
  return {file, sqlite};
}

test('a migration that rebuilds a table other rows point at (calendars, for items) runs; Google\'s colours take the old swatches\' places', () => {
  const {file, sqlite} = migratedBefore('0082');
  const at = '2026-10-07T16:00:00.000Z';
  sqlite.prepare("INSERT INTO accounts (id, provider, label, address, colour, icon, position, created_at) VALUES (1, 'gmail', 'Personal', 'user@example.com', 'cool', 'person', 0, ?)").run(at);
  sqlite.prepare("INSERT INTO calendars (id, provider, provider_id, account_id, name, colour, position) VALUES (1, 'google', 'user@example.com', 1, 'Personal', 'cool', 0), (2, 'google', 'classes@example.com', 1, 'Classes', 'warm', 1)").run();
  sqlite.prepare("INSERT INTO items (id, calendar_id, provider_id, kind, title, colour, all_day, start_date, end_date) VALUES (1, 1, 'dinner', 'event', 'Dinner', 'violet', 1, '2026-10-09', '2026-10-10'), (2, 2, 'lecture', 'event', 'Lecture', NULL, 1, '2026-10-09', '2026-10-10')").run();
  sqlite.prepare("INSERT INTO commands (target, target_id, kind, state, payload, previous, created_at) VALUES ('calendar', 2, 'calendar_colour', 'failed', '{\"colour\":\"sun\"}', '{\"calendars\":[{\"id\":2,\"colour\":\"warm\"}]}', ?), ('item', 1, 'item_update', 'pending', '{\"item_id\":1,\"changes\":{\"colour\":\"alert\"}}', NULL, ?)").run(at, at);
  sqlite.close();

  const opened = openDatabase(file);
  try {
    const db = opened.sqlite;
    expect(db.prepare('SELECT id, name, colour FROM calendars ORDER BY id').all()).toEqual([{id: 1, name: 'Personal', colour: 'peacock'}, {id: 2, name: 'Classes', colour: 'mango'}]);
    expect(db.prepare('SELECT id, calendar_id, colour FROM items ORDER BY id').all()).toEqual([{id: 1, calendar_id: 1, colour: 'grape'}, {id: 2, calendar_id: 2, colour: null}]);
    expect(db.prepare('SELECT payload, previous FROM commands ORDER BY id').all()).toEqual([
      {payload: '{"colour":"citron"}', previous: '{"calendars":[{"id":2,"colour":"mango"}]}'},
      {payload: '{"item_id":1,"changes":{"colour":"tomato"}}', previous: null},
    ]);
    expect(db.pragma('foreign_key_check')).toEqual([]);
    expect(db.pragma('foreign_keys', {simple: true})).toBe(1);
    expect(() => db.prepare("INSERT INTO items (calendar_id, provider_id, kind, title, all_day, start_date, end_date) VALUES (99, 'x', 'event', 'x', 1, '2026-10-09', '2026-10-10')").run()).toThrow(/FOREIGN KEY/);
  } finally {
    opened.sqlite.close();
  }
});

test.each([
  ['Todoist hidden: every project hides, and its calendar shows again', 0, [0, 0]],
  ['Todoist shown: every project shows', 1, [1, 1]],
])('the projects\' checkboxes come in: %s', (_name, todoistVisible, projects) => {
  const {file, sqlite} = migratedBefore('0092');
  sqlite.prepare("INSERT INTO calendars (id, provider, provider_id, name, position, visible) VALUES (1, 'google', 'user@example.com', 'Personal', 0, 0), (4, 'todoist', 'todoist', 'Todoist', 1, ?)").run(todoistVisible);
  sqlite.prepare("INSERT INTO todoist_projects (provider_id, name, position, inbox) VALUES ('p-inbox', 'Inbox', 0, 1), ('p-home', 'Home', 1, 0)").run();
  sqlite.close();

  const opened = openDatabase(file);
  try {
    const db = opened.sqlite;
    expect(db.prepare('SELECT visible FROM todoist_projects ORDER BY position').all().map(row => (row as {visible: number}).visible)).toEqual(projects);
    // Another calendar's checkbox stays as it was.
    expect(db.prepare('SELECT id, visible FROM calendars ORDER BY id').all()).toEqual([{id: 1, visible: 0}, {id: 4, visible: 1}]);
  } finally {
    opened.sqlite.close();
  }
});
