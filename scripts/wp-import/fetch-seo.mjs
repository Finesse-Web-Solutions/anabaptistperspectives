#!/usr/bin/env node
// Reads the SEO head Rank Math renders on every public URL in the sitemap snapshot:
// <title>, meta description, robots, canonical and og:image. These are what search
// engines see today, so the new site can keep them. Read-only, three requests at a time.
//
//   node scripts/wp-import/fetch-public.mjs   (writes sitemap-urls.json first)
//   node scripts/wp-import/fetch-seo.mjs      (writes migration/snapshot/seo.json)

import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const DIR = join(process.cwd(), 'migration', 'snapshot');
const UA = 'AP-site-migration/1.0';
const CONCURRENCY = 3;

const decode = (s) => s
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n))
  .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
  .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&');

function meta(head, attr, key) {
  for (const tag of head.match(/<meta\b[^>]*>/gi) || []) {
    if (new RegExp(`${attr}\\s*=\\s*["']${key}["']`, 'i').test(tag)) {
      const m = tag.match(/content\s*=\s*"([^"]*)"|content\s*=\s*'([^']*)'/i);
      if (m) return decode(m[1] ?? m[2]).trim();
    }
  }
  return null;
}

async function read(url) {
  const res = await fetch(url, { headers: { 'user-agent': UA }, redirect: 'manual' });
  const out = { url, status: res.status };
  if (res.status >= 300 && res.status < 400) { out.location = res.headers.get('location'); return out; }
  if (res.status !== 200) return out;
  const html = await res.text();
  const head = html.slice(0, html.search(/<\/head>/i) + 1 || 200_000);
  out.title = decode((head.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || '').trim()) || null;
  out.description = meta(head, 'name', 'description');
  out.robots = meta(head, 'name', 'robots');
  out.canonical = head.match(/<link\b[^>]*rel=["']canonical["'][^>]*>/i)?.[0].match(/href=["']([^"']+)/i)?.[1] || null;
  out.ogTitle = meta(head, 'property', 'og:title');
  out.ogDescription = meta(head, 'property', 'og:description');
  out.ogImage = meta(head, 'property', 'og:image');
  return out;
}

const urls = JSON.parse(await readFile(join(DIR, 'sitemap-urls.json'), 'utf8'));
const results = new Array(urls.length);
let next = 0, done = 0;
await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
  while (next < urls.length) {
    const i = next++;
    for (let attempt = 1; ; attempt++) {
      try { results[i] = await read(urls[i]); break; }
      catch (error) { if (attempt === 3) { results[i] = { url: urls[i], error: String(error) }; break; } await new Promise(r => setTimeout(r, 1000 * attempt)); }
    }
    if (++done % 100 === 0) console.log(`${done}/${urls.length}`);
  }
}));
await writeFile(join(DIR, 'seo.json'), JSON.stringify({ fetchedAt: new Date().toISOString(), pages: results }, null, 1));
const by = results.reduce((m, r) => (m[r.error ? 'error' : r.status] = (m[r.error ? 'error' : r.status] || 0) + 1, m), {});
console.log('done', by);
