#!/usr/bin/env node
// Writes migration/out/load.sql from migration/out/ap-v2.sqlite in a form Cloudflare D1 accepts
// (plain quoted literals; no PRAGMA/transactions; tables in dependency order).
//
//   node scripts/wp-import/export-d1-sql.mjs
//   npx wrangler d1 execute DB --local --config wrangler.preview.jsonc --persist-to .wrangler/v2-test --file migration/out/load.sql

import { DatabaseSync } from 'node:sqlite';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = process.cwd();
const db = new DatabaseSync(join(ROOT, 'migration', 'out', 'ap-v2.sqlite'), { readOnly: true });
const schema = readFileSync(join(ROOT, 'db', 'v2', 'schema.sql'), 'utf8').replace(/^PRAGMA[^\n]*\n/gm, '');

const lit = (v) => {
  if (v === null || v === undefined) return 'NULL';
  if (typeof v === 'number' || typeof v === 'bigint') return String(v);
  return `'${String(v).replace(/'/g, "''")}'`;
};

// Creation order in schema.sql is already dependency order.
// D1 rejects statements over 100 KB, so long text is inserted empty and appended in chunks.
const MAX = 30_000; // characters; at most 3 bytes each in this content, so under the 100 KB limit
const tables = [...schema.matchAll(/CREATE TABLE (\w+)/g)].map((m) => m[1]);
const out = [schema.trim(), ''];
let rows = 0;
let split = 0;
for (const t of tables) {
  const info = db.prepare(`PRAGMA table_info(${t})`).all();
  const cols = info.map((c) => c.name);
  const pk = info.filter((c) => c.pk > 0).sort((a, b) => a.pk - b.pk).map((c) => c.name);
  // Self-referencing items: insert parents first.
  const order = t === 'items' ? ' ORDER BY parent_item_id IS NOT NULL' : '';
  for (const r of db.prepare(`SELECT * FROM ${t}${order}`).all()) {
    const long = cols.filter((c) => typeof r[c] === 'string' && r[c].length > MAX);
    out.push(`INSERT INTO ${t} (${cols.join(',')}) VALUES (${cols.map((c) => (long.includes(c) ? "''" : lit(r[c]))).join(',')});`);
    const where = pk.map((c) => `${c}=${lit(r[c])}`).join(' AND ');
    for (const c of long) {
      for (let i = 0; i < r[c].length; i += MAX) out.push(`UPDATE ${t} SET ${c}=${c}||${lit(r[c].slice(i, i + MAX))} WHERE ${where};`);
      split++;
    }
    rows++;
  }
}
if (split) console.log(`${split} long field(s) split into chunks`);
writeFileSync(join(ROOT, 'migration', 'out', 'load.sql'), `${out.join('\n')}\n`);
console.log(`load.sql: ${tables.length} tables, ${rows} rows`);
