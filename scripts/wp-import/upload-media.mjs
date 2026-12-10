#!/usr/bin/env node
// Puts the copied media files into the site's R2 bucket under each media row's r2_key.
// Run after fetch-media.mjs and transform.mjs. Local by default; --remote writes to the
// real bucket and belongs to switchover, once Anabaptist Perspectives owns the account.
//
//   node scripts/wp-import/upload-media.mjs                    (local dev bucket)
//   node scripts/wp-import/upload-media.mjs --limit 5          (try a few first)
//   node scripts/wp-import/upload-media.mjs --remote --bucket <name>

import { execFile } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { promisify } from 'node:util';

const run = promisify(execFile);
const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const value = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback);
const remote = flag('--remote');
const bucket = value('--bucket', 'ap-studio-media');
const limit = Number(value('--limit', Infinity));
const ROOT = process.cwd();

const manifest = JSON.parse(readFileSync(join(ROOT, 'migration', 'media', 'manifest.json'), 'utf8')).files;
const db = new DatabaseSync(join(ROOT, 'migration', 'out', 'ap-v2.sqlite'), { readOnly: true });
const rows = db.prepare('SELECT id, url, r2_key, mime FROM media WHERE r2_key IS NOT NULL ORDER BY id').all().slice(0, limit);

let next = 0, done = 0;
const failed = [];
// The local bucket handles one wrangler process at a time; the real one takes several.
await Promise.all(Array.from({ length: remote ? 4 : 1 }, async () => {
  while (next < rows.length) {
    const row = rows[next++];
    const file = manifest[row.url]?.file && join(ROOT, manifest[row.url].file);
    if (!file || !existsSync(file)) { failed.push(`${row.id}: file missing`); continue; }
    try {
      await run('npx', ['wrangler', 'r2', 'object', 'put', `${bucket}/${row.r2_key}`, '--file', file,
        '--content-type', row.mime || 'application/octet-stream', remote ? '--remote' : '--local'], { cwd: ROOT });
    } catch (error) {
      failed.push(`${row.id}: ${String(error.stderr || error).split('\n').find(Boolean)}`);
    }
    if (++done % 50 === 0) console.log(`${done}/${rows.length}`);
  }
}));
console.log(`${rows.length - failed.length} of ${rows.length} uploaded to ${remote ? 'remote' : 'local'} bucket ${bucket}`);
if (failed.length) console.log(failed.join('\n'));
