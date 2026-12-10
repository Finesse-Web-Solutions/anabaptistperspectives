#!/usr/bin/env node
// Fetches everything the old WordPress site and Captivate expose publicly into
// migration/snapshot/ (git-ignored). Re-runnable: each run overwrites the snapshot,
// so content stays in sync until switchover. Read-only against both services.
//
//   node scripts/wp-import/fetch-public.mjs
//
// Login-only data (people, unpublished items) comes from a separate admin export;
// see docs/stage1-schema.md.

import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const SITE = 'https://anabaptistperspectives.org';
const FEEDS = {
  'anabaptist-perspectives': 'https://feeds.captivate.fm/anabaptist-perspectives/',
  'essays-for-king-jesus': 'https://feeds.captivate.fm/essays-for-king-jesus/',
};
const OUT = join(process.cwd(), 'migration', 'snapshot');
const UA = 'AP-site-migration/1.0';

const COLLECTIONS = {
  episode: 'id,author,date,date_gmt,modified_gmt,slug,status,link,title,content,excerpt,featured_media,categories,tags,series,season,acf',
  posts: 'id,author,date,date_gmt,modified_gmt,slug,status,link,title,content,excerpt,featured_media,categories,tags,series,acf',
  pages: 'id,date,modified_gmt,slug,status,link,title,content,excerpt,parent,template',
  captivate_podcast: 'id,date,slug,status,link,title,acf',
  supporters_update: 'id,date,date_gmt,modified_gmt,slug,status,link,title,content,excerpt,featured_media',
  categories: 'id,count,name,slug,description,parent,link',
  tags: 'id,count,name,slug,description,link',
  series: 'id,count,name,slug,description,link',
  season: 'id,count,name,slug,description,link',
  media: 'id,date,slug,source_url,alt_text,caption,mime_type,media_details.width,media_details.height,post',
};

async function getJson(url, attempt = 1) {
  const res = await fetch(url, { headers: { 'User-Agent': UA } });
  if (!res.ok) {
    if (attempt < 4 && res.status >= 500) {
      await new Promise((r) => setTimeout(r, 1000 * attempt));
      return getJson(url, attempt + 1);
    }
    throw new Error(`${res.status} ${url}`);
  }
  return { body: await res.json(), totalPages: Number(res.headers.get('x-wp-totalpages') || 1) };
}

async function fetchCollection(name, fields) {
  const items = [];
  let page = 1;
  let totalPages = 1;
  do {
    const url = `${SITE}/wp-json/wp/v2/${name}?per_page=100&page=${page}&_fields=${fields}`;
    const { body, totalPages: tp } = await getJson(url);
    totalPages = tp;
    items.push(...body);
    page++;
  } while (page <= totalPages);
  return items;
}

const decode = (s = '') =>
  s.replace(/^<!\[CDATA\[|\]\]>$/g, '')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'").replace(/&amp;/g, '&');
const tag = (xml, name) => {
  const m = xml.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`));
  return m ? decode(m[1].trim()) : '';
};
const attr = (xml, name, a) => {
  const m = xml.match(new RegExp(`<${name}\\s[^>]*${a}="([^"]*)"`));
  return m ? decode(m[1]) : '';
};

function parseFeed(xml) {
  return [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].map(([, it]) => ({
    guid: tag(it, 'guid'),
    title: tag(it, 'title'),
    link: tag(it, 'link'),
    pubDate: tag(it, 'pubDate'),
    mp3: attr(it, 'enclosure', 'url'),
    bytes: Number(attr(it, 'enclosure', 'length') || 0),
    duration: tag(it, 'itunes:duration'),
    episode: tag(it, 'itunes:episode'),
    season: tag(it, 'itunes:season'),
    episodeType: tag(it, 'itunes:episodeType'),
    image: attr(it, 'itunes:image', 'href'),
    transcripts: [...it.matchAll(/<podcast:transcript\s[^>]*url="([^"]*)"[^>]*type="([^"]*)"/g)].map((m) => ({ url: decode(m[1]), type: m[2] })),
  }));
}

await mkdir(OUT, { recursive: true });
const summary = { fetchedAt: new Date().toISOString(), counts: {} };

for (const [name, fields] of Object.entries(COLLECTIONS)) {
  process.stdout.write(`${name}… `);
  const items = await fetchCollection(name, fields);
  await writeFile(join(OUT, `${name}.json`), JSON.stringify(items, null, 1));
  summary.counts[name] = items.length;
  console.log(items.length);
}

for (const [name, url] of Object.entries(FEEDS)) {
  process.stdout.write(`feed ${name}… `);
  const res = await fetch(url, { headers: { 'User-Agent': UA } });
  if (!res.ok) throw new Error(`${res.status} ${url}`);
  const items = parseFeed(await res.text());
  await writeFile(join(OUT, `captivate-${name}.json`), JSON.stringify(items, null, 1));
  summary.counts[`captivate-${name}`] = items.length;
  console.log(items.length);
}

// Every URL the old site advertises, so the transform can prove none of them will 404.
process.stdout.write('sitemaps… ');
const locs = async (url) => {
  const res = await fetch(url, { headers: { 'User-Agent': UA } });
  if (!res.ok) throw new Error(`${res.status} ${url}`);
  return [...(await res.text()).matchAll(/<loc>\s*([^<]+?)\s*<\/loc>/g)].map((m) => decode(m[1]));
};
const sitemapUrls = new Set();
for (const child of await locs(`${SITE}/sitemap_index.xml`)) {
  for (const u of await locs(child)) sitemapUrls.add(u);
}
await writeFile(join(OUT, 'sitemap-urls.json'), JSON.stringify([...sitemapUrls].sort(), null, 1));
summary.counts.sitemapUrls = sitemapUrls.size;
console.log(sitemapUrls.size);

await writeFile(join(OUT, '_summary.json'), JSON.stringify(summary, null, 1));
console.log(`Snapshot written to ${OUT}`);
