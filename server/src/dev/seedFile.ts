// `npm run seed`'s work: the sample into a database file (and News's images beside it). It refuses
// one that isn't empty unless asked to start over. Starting over keeps the secrets stored in
// Settings (the dev Anthropic key among them), still sealed: the key file beside the database that
// seals them is never touched, so they open as before and nobody pastes a key again after a reset.
// With a snapshot's directory, it loads real news in place of the sample's (src/dev/newsSnapshot.ts).
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import {openDatabase} from '../db/open.ts';
import * as t from '../db/schema.ts';
import {newsImagesDir} from '../news/images.ts';
import {seedSampleData} from './sample.ts';

export function seedFile(file: string, {reset = false, newsSnapshot = null}: {reset?: boolean; newsSnapshot?: string | null} = {}) {
  const images = newsImagesDir(path.dirname(file));
  const kept = reset ? sealedSecrets(file) : [];
  if (reset) {
    for (const suffix of ['', '-wal', '-shm']) fs.rmSync(`${file}${suffix}`, {force: true});
    fs.rmSync(images, {recursive: true, force: true});
  }
  const {sqlite, db} = openDatabase(file);
  try {
    const seeded = seedSampleData({sqlite, db}, {newsImagesDir: images, usage: true, newsSnapshot});
    if (kept.length) db.insert(t.secrets).values(kept).run();
    return seeded;
  } finally {
    sqlite.close();
  }
}

/** The secrets a database holds, as stored (sealed), or none when there's no database or no table. */
function sealedSecrets(file: string): (typeof t.secrets.$inferInsert)[] {
  if (!fs.existsSync(file)) return [];
  const sqlite = new Database(file, {fileMustExist: true});
  try {
    const table = sqlite.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'secrets'").get();
    if (!table) return [];
    return (sqlite.prepare('SELECT name, ciphertext, updated_at AS updatedAt FROM secrets').all() as (typeof t.secrets.$inferInsert)[]);
  } finally {
    sqlite.close();
  }
}
