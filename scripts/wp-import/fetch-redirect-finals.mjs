#!/usr/bin/env node
// For every exact source in the Rank Math redirect export, asks the live site where that
// URL finally lands (following Rank Math, WordPress slug guessing and any chains). Many
// Rank Math targets are old short slugs that only work through WordPress's guessing, so
// the final URL is the destination the new site must use. Read-only, three at a time.
//
//   node scripts/wp-import/fetch-redirect-finals.mjs
//   (reads migration/admin/rankmath-redirects.json, writes migration/snapshot/redirect-finals.json)

import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const SITE = 'https://anabaptistperspectives.org';
const UA = 'AP-site-migration/1.0';
const exported = JSON.parse(await readFile(join(process.cwd(), 'migration', 'admin', 'rankmath-redirects.json'), 'utf8'));
const sources = [...new Set(exported.redirects.flatMap((r) => r.sources.filter((s) => s.comparison === 'exact').map((s) => s.pattern)))];

const finals = {};
let next = 0;
await Promise.all(Array.from({ length: 3 }, async () => {
  while (next < sources.length) {
    const source = sources[next++];
    const url = `${SITE}/${source.replace(/^\/+/, '')}`;
    try {
      const res = await fetch(url, { headers: { 'user-agent': UA }, redirect: 'follow' });
      await res.body?.cancel();
      finals[source] = { final: res.url, status: res.status, redirected: res.redirected };
    } catch (error) {
      finals[source] = { error: String(error) };
    }
  }
}));
await writeFile(join(process.cwd(), 'migration', 'snapshot', 'redirect-finals.json'), JSON.stringify({ fetchedAt: new Date().toISOString(), finals }, null, 1));
const tally = Object.values(finals).reduce((m, f) => (m[f.error ? 'error' : f.status] = (m[f.error ? 'error' : f.status] || 0) + 1, m), {});
console.log(sources.length, 'sources', tally);
