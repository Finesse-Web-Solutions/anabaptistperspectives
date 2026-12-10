#!/usr/bin/env node
// Downloads every media file the old site uses, so the new site can serve them from its
// own storage: the whole WordPress media library plus every file linked inline from
// content (snapshot JSON and src/data). Files go to migration/media/files/<host>/<path>
// (git-ignored) with a manifest. Re-runnable: files already on disk are skipped.
//
//   node scripts/wp-import/fetch-media.mjs
//
// CSV files are never downloaded: the library holds donation imports and subscriber
// lists, which stay out of the new site (donor data lives in LGL).

import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { FILE_URL, isExcluded } from './media-urls.mjs';

const ROOT = process.cwd();
const SNAP = join(ROOT, 'migration', 'snapshot');
const OUT = join(ROOT, 'migration', 'media');
const UA = 'AP-site-migration/1.0';
const CONCURRENCY = 4;

const urls = new Map(); // url → where it was found
const add = (url, from) => { if (!isExcluded(url) && !urls.has(url)) urls.set(url, from); };

const library = JSON.parse(readFileSync(join(SNAP, 'media.json'), 'utf8'));
for (const m of library) if (m.mime_type !== 'text/csv') add(m.source_url, 'library');
for (const file of readdirSync(SNAP).filter((f) => f.endsWith('.json') && f !== 'media.json')) {
  const text = readFileSync(join(SNAP, file), 'utf8').replace(/\\\//g, '/');
  for (const [u] of text.matchAll(FILE_URL)) add(u, file);
}
for (const file of readdirSync(join(ROOT, 'src', 'data'))) {
  for (const [u] of readFileSync(join(ROOT, 'src', 'data', file), 'utf8').matchAll(FILE_URL)) add(u, `src/data/${file}`);
}

const localPath = (url) => {
  const u = new URL(url);
  return join(OUT, 'files', u.host, decodeURIComponent(u.pathname).replace(/^\/+/, '').replace(/\.\.+/g, '.'));
};

const manifestFile = join(OUT, 'manifest.json');
const previous = existsSync(manifestFile) ? JSON.parse(await readFile(manifestFile, 'utf8')).files : {};
const files = {};
const list = [...urls.keys()];
let next = 0, done = 0, bytes = 0;
await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
  while (next < list.length) {
    const url = list[next++];
    const file = localPath(url);
    if (previous[url]?.status === 200 && existsSync(file)) { files[url] = previous[url]; bytes += previous[url].bytes; done++; continue; }
    for (let attempt = 1; ; attempt++) {
      try {
        const res = await fetch(url, { headers: { 'user-agent': UA } });
        if (!res.ok) { files[url] = { status: res.status, from: urls.get(url) }; await res.body?.cancel(); break; }
        const body = Buffer.from(await res.arrayBuffer());
        await mkdir(dirname(file), { recursive: true });
        await writeFile(file, body);
        files[url] = {
          status: 200, file: file.slice(ROOT.length + 1), bytes: body.length,
          mime: (res.headers.get('content-type') || '').split(';')[0], sha256: createHash('sha256').update(body).digest('hex'), from: urls.get(url),
        };
        bytes += body.length;
        break;
      } catch (error) {
        if (attempt === 3) { files[url] = { status: 'error', error: String(error), from: urls.get(url) }; break; }
        await new Promise((r) => setTimeout(r, 1500 * attempt));
      }
    }
    if (++done % 100 === 0) console.log(`${done}/${list.length}  ${(bytes / 1e6).toFixed(0)} MB`);
  }
}));

await mkdir(OUT, { recursive: true });
await writeFile(manifestFile, JSON.stringify({ fetchedAt: new Date().toISOString(), files }, null, 1));
const tally = Object.values(files).reduce((m, f) => (m[f.status] = (m[f.status] || 0) + 1, m), {});
console.log(`${list.length} files, ${(bytes / 1e6).toFixed(0)} MB`, tally);
