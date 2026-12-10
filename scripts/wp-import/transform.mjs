#!/usr/bin/env node
// Turns the WordPress/Captivate snapshot into the Stage 1 schema (db/v2/schema.sql).
//
//   node scripts/wp-import/fetch-public.mjs   # refresh the public snapshot
//   node scripts/wp-import/transform.mjs      # build migration/out/ap-v2.sqlite + review.md
//
// Inputs (all git-ignored except the repo files):
//   migration/snapshot/*.json             public WordPress REST + Captivate feeds
//   migration/admin/*.json                login-only export: people and unpublished items
//   src/data/origins.ts                   current Origins content
//   audit/anabaptistperspectives.org/crawl.json   every URL on the old site (for redirects)
//
// IDs are deterministic (derived from WordPress IDs/slugs), so re-running produces the
// same rows and a later load into D1 can upsert instead of duplicating.

import { DatabaseSync } from 'node:sqlite';
import { readFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { FILE_URL, isExcluded } from './media-urls.mjs';

const ROOT = process.cwd();
const SNAP = join(ROOT, 'migration', 'snapshot');
const ADMIN = join(ROOT, 'migration', 'admin');
const OUT = join(ROOT, 'migration', 'out');
const DB_FILE = join(OUT, 'ap-v2.sqlite');
const NOW = new Date().toISOString();
const SITE = 'https://anabaptistperspectives.org';

const readJson = (p, fallback) => (existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : fallback);
const snap = (name) => readJson(join(SNAP, `${name}.json`), []);

// ---------- helpers ----------
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', hellip: '…', ndash: '–', mdash: '—', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“' };
const decode = (s = '') =>
  String(s)
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&([a-z]+);/gi, (m, n) => ENT[n.toLowerCase()] ?? m);
const plain = (html = '') => decode(String(html).replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
const pathOf = (url = '') => {
  try { const p = new URL(url, SITE).pathname; return p.endsWith('/') ? p : `${p}/`; } catch { return ''; }
};
const slugify = (s) => plain(s).toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const normKey = (s) => plain(s).toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, '');
const iso = (gmt) => (gmt ? `${gmt.replace(' ', 'T')}${/Z$/.test(gmt) ? '' : 'Z'}` : null);
const blurbOf = (html, max = 240) => {
  const t = plain(html).replace(/\s*\[…\]$|\s*\[\.\.\.\]$/, '');
  if (t.length <= max) return t;
  const cut = t.slice(0, max);
  const end = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('? '), cut.lastIndexOf('! '));
  return end > 80 ? cut.slice(0, end + 1) : `${cut.replace(/\s+\S*$/, '')}…`;
};
const runtime = (d = '') => {
  const s = String(d).trim();
  if (/^\d+$/.test(s)) return +s || null;
  const m = s.match(/^(\d+)\s*min/);
  if (m) return +m[1] * 60;
  const parts = s.split(':').map(Number);
  if (parts.some(Number.isNaN) || !parts.length) return null;
  return parts.reduce((a, b) => a * 60 + b, 0) || null;
};
const parseCode = (code) => {
  const m = String(code || '').trim().match(/^([A-Za-z]+-?)?(\d+)/);
  return m ? { prefix: (m[1] || '').replace(/-$/, '').toUpperCase(), number: +m[2] } : { prefix: '', number: null };
};
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const blocksToHtml = (blocks = []) => blocks.map((b) => (b.kind === 'heading' ? `<h2>${esc(b.text)}</h2>` : `<p>${esc(b.text)}</p>`)).join('\n');

// ---------- load inputs ----------
const episodes = snap('episode');
const posts = snap('posts');
const pages = snap('pages');
const capPosts = snap('captivate_podcast');
const categories = snap('categories');
const tags = snap('tags');
const seriesTerms = snap('series');
const seasons = snap('season');
const mediaList = snap('media');
const feedMain = snap('captivate-anabaptist-perspectives');
const feedEssays = snap('captivate-essays-for-king-jesus');
const adminExport = readJson(join(ADMIN, 'ap-wp-admin-export.json'), { people: [], unpublished: {} });
const essayAuthors = readJson(join(ADMIN, 'ap-wp-essay-authors.json'), { people: [] });
const crawl = readJson(join(ROOT, 'audit', 'anabaptistperspectives.org', 'crawl.json'), { pages: [] });
const { originsData } = await import(join(ROOT, 'src', 'data', 'origins.ts'));

if (!episodes.length) throw new Error('No snapshot found. Run scripts/wp-import/fetch-public.mjs first.');

// ---------- fresh database ----------
mkdirSync(OUT, { recursive: true });
rmSync(DB_FILE, { force: true });
const db = new DatabaseSync(DB_FILE);
db.exec(readFileSync(join(ROOT, 'db', 'v2', 'schema.sql'), 'utf8'));
db.exec('BEGIN');

const insert = (table, row) => {
  const cols = Object.keys(row);
  db.prepare(`INSERT INTO ${table} (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`)
    .run(...cols.map((c) => (typeof row[c] === 'boolean' ? Number(row[c]) : row[c] ?? null)));
};

const review = {
  duplicateCodes: [], noCode: [], unusualPrefix: [], multiSeries: [], mergedTerms: [], flaggedTerms: [],
  missingPeople: new Map(), emDashTitles: [], noAudio: [], unpublished: [], skippedUnpublishedPages: [],
  redirectsReview: [], uncovered: [], originsNoCode: [],
};

// ---------- media ----------
const mediaById = new Map(mediaList.map((m) => [m.id, m]));
const mediaIds = new Set();
function mediaFromWp(wpId) {
  if (!wpId) return null;
  const id = `med_wp_${wpId}`;
  if (mediaIds.has(id)) return id;
  const m = mediaById.get(+wpId);
  if (!m) return null;
  insert('media', {
    id, url: m.source_url, mime: m.mime_type, width: m.media_details?.width ?? null, height: m.media_details?.height ?? null,
    alt: m.alt_text || '', caption: plain(m.caption?.rendered || ''), wp_media_id: m.id, created_at: iso(m.date) || NOW,
  });
  mediaIds.add(id);
  return id;
}
function mediaFromUrl(url, alt = '') {
  if (!url) return null;
  const id = `med_url_${slugify(url).slice(-60)}`;
  if (!mediaIds.has(id)) {
    insert('media', { id, url, alt, created_at: NOW });
    mediaIds.add(id);
  }
  return id;
}

// ---------- people ----------
const peopleByWp = new Map();
const allPeople = [...adminExport.people, ...essayAuthors.people.filter((p) => !adminExport.people.some((q) => q.wp_user_id === p.wp_user_id))];
const usedPersonSlugs = new Set();
for (const p of allPeople) {
  if (!p.display_name) continue;
  const roles = p.roles_on_content || [];
  const role_category = roles.includes('role:staff') ? 'staff' : roles.includes('role:board_member') ? 'board' : roles.includes('role:advisor') ? 'advisor' : 'contributor';
  let slug = p.slug || slugify(p.display_name);
  if (usedPersonSlugs.has(slug)) slug = `${slug}-${p.wp_user_id}`;
  usedPersonSlugs.add(slug);
  const photo = mediaFromWp(p.picture_id) || mediaFromUrl(p.picture_url, p.display_name);
  const bio = p.bio_html?.trim() || (p.description?.trim() ? `<p>${esc(p.description.trim())}</p>` : '');
  const id = `per_wp_${p.wp_user_id}`;
  insert('people', {
    id, slug, path: `/people/${slug}/`, name: decode(p.display_name),
    sort_name: p.last_name ? `${p.last_name}, ${p.first_name}`.trim() : decode(p.display_name),
    photo_media_id: photo, bio_html: bio, role_category, role_title: p.position || '', email: p.email || '',
    website: p.url || '', show_on_about: role_category !== 'contributor' ? 1 : 0, wp_user_id: p.wp_user_id,
    created_at: NOW, updated_at: NOW,
  });
  peopleByWp.set(p.wp_user_id, id);
}

// ---------- terms (with duplicate merging) ----------
const termIdByWp = new Map(); // `${taxonomy}:${wpId}` -> canonical term id
function loadTaxonomy(taxonomy, list) {
  const groups = new Map();
  for (const t of list) {
    const k = normKey(t.name);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(t);
  }
  for (const group of groups.values()) {
    group.sort((a, b) => b.count - a.count || a.slug.length - b.slug.length);
    const [canon, ...dupes] = group;
    const canonId = `trm_${taxonomy}_${canon.slug}`;
    insert('terms', { id: canonId, taxonomy, slug: canon.slug, name: decode(canon.name), description: plain(canon.description || ''), wp_term_id: canon.id });
    termIdByWp.set(`${taxonomy}:${canon.id}`, canonId);
    for (const d of dupes) {
      const id = `trm_${taxonomy}_${d.slug}`;
      insert('terms', { id, taxonomy, slug: d.slug, name: decode(d.name), merged_into_id: canonId, wp_term_id: d.id });
      termIdByWp.set(`${taxonomy}:${d.id}`, canonId);
      review.mergedTerms.push({ taxonomy, from: `${decode(d.name)} (/${taxonomy === 'tag' ? 'tag' : taxonomy}/${d.slug}/, ${d.count})`, into: `${decode(canon.name)} (${canon.count})` });
    }
  }
}
loadTaxonomy('category', categories);
loadTaxonomy('tag', tags);
loadTaxonomy('season', seasons);
for (const c of categories) if (/uncategorized|ask anabaptist perspectives anything/i.test(decode(c.name))) review.flaggedTerms.push(`Category "${decode(c.name)}" (${c.count} items): ${/uncategorized/i.test(c.name) ? 'retire, or reassign its items' : 'not found in any AP source per BRAND.md; confirm or retire'}`);
for (const t of tags) if (/partner/i.test(t.name)) review.flaggedTerms.push(`Tag "${decode(t.name)}" (${t.count} items): Partner Program is retired; its URL already redirects to /episodes/`);
for (const s of seasons) if (/partner/i.test(s.name)) review.flaggedTerms.push(`Season "${s.name}" (${s.count} items): Partner Program is retired; keep as a label or drop`);
insert('terms', { id: 'trm_collection_origins', taxonomy: 'collection', slug: 'origins', name: 'Anabaptist Origins' });

// ---------- series ----------
const seriesIdByWp = new Map();
const PARTNER_SERIES = new Set(seriesTerms.filter((s) => s.slug === 'partner').map((s) => s.id));
{
  const groups = new Map();
  for (const s of seriesTerms) {
    if (PARTNER_SERIES.has(s.id)) continue;
    const k = normKey(s.name);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(s);
  }
  for (const group of groups.values()) {
    group.sort((a, b) => b.count - a.count);
    const [canon, ...dupes] = group;
    const isDS = canon.slug === 'dev-servant';
    const isOrigins = canon.slug === 'origins';
    const title = isDS ? 'Developing as a Servant' : isOrigins ? 'Anabaptist Origins' : decode(canon.name);
    const id = isOrigins ? 'ser_origins' : `ser_${canon.slug}`;
    insert('series', {
      id, slug: isOrigins ? 'origins' : canon.slug, path: isOrigins ? '/origins/' : `/series/${canon.slug}/`, title,
      description_html: canon.description || '', kind: isDS ? 'lecture_series' : isOrigins ? 'documentary' : 'series',
      sort: 'position', wp_term_id: canon.id,
    });
    for (const s of group) seriesIdByWp.set(s.id, id);
    for (const d of dupes) review.mergedTerms.push({ taxonomy: 'series', from: `${decode(d.name)} (${d.count})`, into: `${title} (${canon.count})` });
  }
}

// ---------- Captivate matching ----------
const feedByPath = new Map([...feedMain, ...feedEssays].map((i) => [pathOf(i.link), i]));
const feedByTitle = new Map([...feedMain, ...feedEssays].map((i) => [normKey(i.title), i]));
const capById = new Map(capPosts.map((c) => [c.id, c]));
function matchFeed(wp) {
  const byPath = feedByPath.get(pathOf(wp.link));
  if (byPath) return byPath;
  const cap = capById.get(+wp.acf?.captivate_episode);
  return cap ? feedByTitle.get(normKey(cap.title?.rendered || '')) : undefined;
}

// ---------- items ----------
const itemIdByPath = new Map();
const usedCodes = new Map(); // code -> item description
const seriesMembers = new Map(); // series id -> [{itemId, number, date}]
const usedPaths = new Set();

function addPeople(itemId, ids, role, ctx) {
  [].concat(ids || []).forEach((raw, i) => {
    const wp = +(raw?.ID ?? raw);
    if (!wp) return;
    const pid = peopleByWp.get(wp);
    if (!pid) {
      if (!review.missingPeople.has(wp)) review.missingPeople.set(wp, []);
      review.missingPeople.get(wp).push(`${role} on ${ctx}`);
      return;
    }
    db.prepare('INSERT OR IGNORE INTO item_people (item_id, person_id, role, position) VALUES (?,?,?,?)').run(itemId, pid, role, i);
  });
}
function addTerms(itemId, wp) {
  const sid = db.prepare('SELECT series_id FROM items WHERE id=?').get(itemId)?.series_id;
  if (sid === 'ser_origins') db.prepare('INSERT OR IGNORE INTO item_terms (item_id, term_id) VALUES (?,?)').run(itemId, 'trm_collection_origins');
  for (const [tax, list] of [['category', wp.categories], ['tag', wp.tags], ['season', wp.season]]) {
    for (const t of list || []) {
      const tid = termIdByWp.get(`${tax}:${t}`);
      if (tid) db.prepare('INSERT OR IGNORE INTO item_terms (item_id, term_id) VALUES (?,?)').run(itemId, tid);
    }
  }
}
function assignSeries(itemId, wp, ctx, number, date) {
  const ids = (wp.series || []).filter((s) => !PARTNER_SERIES.has(s)).map((s) => seriesIdByWp.get(s)).filter(Boolean);
  if (ids.length > 1) review.multiSeries.push(`${ctx}: ${ids.join(', ')} (kept the first)`);
  if (!ids.length) return null;
  if (!seriesMembers.has(ids[0])) seriesMembers.set(ids[0], []);
  seriesMembers.get(ids[0]).push({ itemId, number, date });
  return ids[0];
}
function claimCode(raw, ctx) {
  const code = String(raw || '').trim();
  if (!code) return null;
  if (usedCodes.has(code)) {
    review.duplicateCodes.push({ code, kept: usedCodes.get(code), cleared: ctx });
    return null;
  }
  usedCodes.set(code, ctx);
  return code;
}
function uniquePath(p, fallback) {
  let path = p || fallback;
  if (usedPaths.has(path)) path = fallback;
  usedPaths.add(path);
  return path;
}

const STATUS = { publish: 'published', future: 'scheduled', draft: 'draft', pending: 'draft', private: 'unpublished' };

function importEpisode(e) {
  const title = decode(e.title?.rendered ?? e.title?.raw ?? '');
  const legacy = String(e.acf?.id ?? '').trim();
  const { prefix, number } = parseCode(legacy);
  const isPartner = prefix === 'P' || (e.series || []).some((s) => PARTNER_SERIES.has(s));
  const type = isPartner ? 'partner_episode' : prefix === 'DS' ? 'series_lecture' : prefix === '' && number != null ? 'episode' : 'other_series';
  const status = STATUS[e.status] || 'draft';
  const id = `itm_wp_episode_${e.id}`;
  const ctx = `${legacy || '(no code)'} "${title}" ${pathOf(e.link) || ''} (${(e.date || '').slice(0, 10)})`;
  if (!legacy) review.noCode.push(ctx);
  else if (!['', 'P', 'DS'].includes(prefix)) review.unusualPrefix.push(`${ctx}: typed as other_series`);
  if (/—/.test(title)) review.emDashTitles.push(`${legacy} ${title}`);
  const feed = matchFeed(e);
  if (!feed && status === 'published') review.noAudio.push(ctx);
  const code = claimCode(legacy, ctx);
  const link = e.link && !/[?&]p=\d+/.test(e.link) ? pathOf(e.link) : '';
  const path = uniquePath(status === 'published' ? link : '', `/drafts/episode-${e.id}/`);
  insert('items', {
    id, type, code, legacy_code: legacy || null, code_prefix: prefix, code_number: number, slug: e.slug || `episode-${e.id}`, path,
    title, blurb: blurbOf(e.acf?.description || e.excerpt?.rendered || ''), description_html: e.acf?.description || '',
    body_html: e.content?.rendered || e.content?.raw || '', cover_media_id: mediaFromWp(e.featured_media),
    youtube_url: e.acf?.youtube?.url || '', captivate_guid: feed?.guid || '',
    audio_embed_url: feed ? `https://player.captivate.fm/episode/${feed.guid}` : '', mp3_url: feed?.mp3 || '',
    runtime_seconds: feed ? runtime(feed.duration) : null, publish_at: iso(e.date_gmt), revised_at: iso(e.modified_gmt), status,
    wp_id: e.id, wp_type: 'episode', created_at: iso(e.date_gmt) || NOW, updated_at: iso(e.modified_gmt) || NOW,
    series_id: assignSeries(id, e, ctx, number, e.date),
  });
  itemIdByPath.set(path, id);
  addPeople(id, e.acf?.host, 'host', ctx);
  addPeople(id, e.acf?.guest, 'guest', ctx);
  addTerms(id, e);
  if (feed?.transcripts?.length) {
    const srt = feed.transcripts.find((t) => /srt|vtt/.test(t.type)) || feed.transcripts[0];
    insert('transcripts', { item_id: id, source: 'captivate', source_url: srt.url, updated_at: NOW });
  }
  if (status !== 'published') review.unpublished.push(`${status}: episode "${title}"`);
}

function importEssay(p) {
  const title = decode(p.title?.rendered ?? p.title?.raw ?? '') || `(untitled draft ${p.id})`;
  const status = STATUS[p.status] || 'draft';
  const id = `itm_wp_post_${p.id}`;
  const ctx = `essay "${title}" ${pathOf(p.link)}`;
  if (/—/.test(title)) review.emDashTitles.push(`essay ${title}`);
  const feed = matchFeed(p);
  const link = p.link && !/[?&]p=\d+/.test(p.link) ? pathOf(p.link) : '';
  const path = uniquePath(status === 'published' ? link : '', `/drafts/essay-${p.id}/`);
  insert('items', {
    id, type: 'essay', slug: p.slug || `essay-${p.id}`, path, title,
    blurb: blurbOf(p.excerpt?.rendered || p.content?.rendered || ''), description_html: p.excerpt?.rendered || '',
    body_html: p.content?.rendered || p.content?.raw || '', cover_media_id: mediaFromWp(p.featured_media),
    captivate_guid: feed?.guid || '', narration_audio_url: feed?.mp3 || p.acf?.audio?.url || (typeof p.acf?.audio === 'string' ? p.acf.audio : ''),
    audio_embed_url: feed ? `https://player.captivate.fm/episode/${feed.guid}` : '', runtime_seconds: feed ? runtime(feed.duration) : null,
    publish_at: iso(p.date_gmt), revised_at: iso(p.modified_gmt), status, wp_id: p.id, wp_type: 'post',
    created_at: iso(p.date_gmt) || NOW, updated_at: iso(p.modified_gmt) || NOW,
    series_id: assignSeries(id, p, ctx, null, p.date),
  });
  itemIdByPath.set(path, id);
  addPeople(id, p.acf?.author || p.author, 'author', ctx);
  addPeople(id, p.acf?.narrator, 'narrator', ctx);
  addTerms(id, p);
  const resources = Array.isArray(p.acf?.['collection-resource']) ? p.acf['collection-resource'] : [];
  resources.forEach((r, i) => {
    const url = r?.url?.url || r?.url || r?.link?.url || '';
    if (url) insert('attachments', { id: `att_${id}_${i}`, item_id: id, kind: /\.pdf($|\?)/i.test(url) ? 'pdf' : 'link', url, label: r?.title || r?.label || url, position: i });
  });
  if (status !== 'published') review.unpublished.push(`${status}: essay "${title}"`);
}

const byDate = (a, b) => (a.date || '').localeCompare(b.date || '') || a.id - b.id;
for (const e of [...episodes].sort(byDate)) importEpisode(e);
// An item scheduled when the admin export was taken may be public now: the public copy wins.
const publicIds = (rows) => new Set(rows.map((r) => r.id));
const publicEpisodeIds = publicIds(episodes), publicPostIds = publicIds(posts);
for (const e of [...(adminExport.unpublished.episode || [])].sort(byDate)) if (!publicEpisodeIds.has(e.id)) importEpisode(e);
for (const p of [...posts].sort(byDate)) importEssay(p);
for (const p of [...(adminExport.unpublished.posts || [])].sort(byDate)) if (!publicPostIds.has(p.id)) importEssay(p);
for (const p of adminExport.unpublished.pages || []) review.skippedUnpublishedPages.push(`${p.status}: page "${decode(p.title?.raw || p.title?.rendered || '')}"`);

// ---------- Origins ----------
originsData.episodes.forEach((o, i) => {
  const id = `itm_origins_${o.slug}`;
  const path = uniquePath(`/origins/episodes/${o.slug}/`, `/origins/episodes/${o.slug}-${i}/`);
  insert('items', {
    id, type: 'origins_episode', code: null, legacy_code: o.number, slug: o.slug, path, title: o.title,
    blurb: blurbOf(o.description), description_html: `<p>${esc(o.description)}</p>`, body_html: blocksToHtml(o.blocks),
    cover_media_id: mediaFromUrl(o.image, o.title), youtube_url: o.videoId ? `https://youtu.be/${o.videoId}` : '',
    runtime_seconds: runtime(o.duration), date_range_label: o.years.replace(/\s*–\s*/, '–'), series_id: 'ser_origins',
    series_position: i + 1, status: 'published', wp_type: 'origins', created_at: NOW, updated_at: NOW,
  });
  db.prepare('INSERT OR IGNORE INTO item_terms (item_id, term_id) VALUES (?,?)').run(id, 'trm_collection_origins');
  itemIdByPath.set(path, id);
  review.originsNoCode.push(`${o.number} "${o.title}"`);
});
if (!db.prepare("SELECT 1 FROM series WHERE id='ser_origins'").get()) {
  insert('series', { id: 'ser_origins', slug: 'origins', path: '/origins/', title: 'Anabaptist Origins', kind: 'documentary', sort: 'position' });
}
const locSlugs = new Set();
originsData.locations.forEach((l, i) => {
  let slug = slugify(l.name);
  if (locSlugs.has(slug)) slug = `${slug}-${l.id}`;
  locSlugs.add(slug);
  const id = `loc_${l.id}`;
  insert('origins_locations', {
    id, slug, name: l.name, subtitle: l.subtitle || '', country: l.country || '', lat: l.lat, lng: l.lng, description: l.description || '',
    story_json: JSON.stringify(l.story || []), excerpt: l.excerpt || '', excerpt_source_json: l.excerptSource ? JSON.stringify(l.excerptSource) : null,
    visit: l.visit || '', facts_json: JSON.stringify(l.facts || []), sources_json: JSON.stringify(l.sources || []), sort_order: i,
  });
  (l.photos || []).forEach((p, j) => insert('origins_location_photos', { location_id: id, position: j, src: p.src, caption: p.caption || '' }));
  (l.videos || []).forEach((v, j) => insert('origins_location_videos', {
    location_id: id, position: j, item_id: itemIdByPath.get(v.path) || null, youtube_id: v.videoId, start_seconds: v.start || 0,
    chapter: v.chapter || '', title: v.title || '', image: v.image || '', relationship: v.relationship || '',
  }));
});
originsData.gallery.forEach((g, i) => insert('origins_gallery', { id: `gal_${i + 1}`, image: g.image, full: g.full, caption: g.caption || '', sort_order: i }));
originsData.about.forEach((b, i) => insert('origins_blocks', { section: 'about', position: i, kind: b.kind, text: b.text }));
originsData.resources.forEach((b, i) => insert('origins_blocks', { section: 'resources', position: i, kind: b.kind, text: b.text }));
originsData.timeline.forEach((t, i) => insert('origins_timeline', { id: `tl_${i + 1}`, year_label: t.year, title: t.title, description: t.description || '', sort_order: i }));

// ---------- series positions ----------
for (const [sid, members] of seriesMembers) {
  members.sort((a, b) => (a.number ?? 1e9) - (b.number ?? 1e9) || (a.date || '').localeCompare(b.date || ''));
  members.forEach((m, i) => db.prepare('UPDATE items SET series_position=? WHERE id=?').run(i + 1, m.itemId));
}

// ---------- SEO (Rank Math, as rendered on the live pages) ----------
// seo_title is stored only where an editor wrote a custom title; empty means the default
// "<title> - Anabaptist Perspectives". seo_description keeps what search engines see today.
const seoPages = readJson(join(SNAP, 'seo.json'), { pages: [] }).pages;
const SEO_SUFFIX = /(^|\s)-\s*Anabaptist Perspectives$/;
const SEO_TEMPLATES = [/, Contributor to Anabaptist Perspectives$/, /^Anabaptist Perspectives$/];
const sameText = (a, b) => normKey(a) === normKey(b);
review.seo = { titles: 0, descriptions: 0, nonItemCustomTitles: [] };
for (const page of seoPages) {
  if (page.status !== 200) continue;
  const path = pathOf(page.url);
  const title = decode(page.title || '').replace(SEO_SUFFIX, '').trim();
  const description = decode(page.description || '').trim();
  const id = itemIdByPath.get(path);
  if (!id) {
    if (title && !SEO_SUFFIX.test(decode(page.title || '')) && !SEO_TEMPLATES.some((re) => re.test(title)) && path !== '/') review.seo.nonItemCustomTitles.push(`${path}: "${title}"`);
    continue;
  }
  const item = db.prepare('SELECT title FROM items WHERE id=?').get(id);
  const customTitle = title && !sameText(title, item.title) ? title : '';
  db.prepare('UPDATE items SET seo_title=?, seo_description=? WHERE id=?').run(customTitle, description, id);
  if (customTitle) review.seo.titles++;
  if (description) review.seo.descriptions++;
}

// ---------- redirects ----------
// Static pages Josh builds (Stage 1 list). Old WordPress page slugs that map onto them.
const STATIC_PAGES = {
  '/about/': '/about/', '/follow/': '/follow/', '/contact/': '/contact/', '/events/': '/events/',
  '/privacy-policy/': '/privacy/', '/privacy/': '/privacy/', '/terms/': '/terms/', '/site-terms/': '/terms/', '/terms-of-service/': '/terms/',
  '/submit-an-essay/': '/submit-an-essay/', '/submit/': '/submit-an-essay/', '/donate/': '/donate/', '/give/': '/donate/',
  '/listen-by-phone/': '/listen-by-phone/', '/phone/': '/listen-by-phone/', '/books/': '/books/', '/in-god-we-dont-trust/': '/books/',
  '/episodes/': '/episodes/', '/essays/': '/essays/', '/people/': '/people/', '/': '/',
  '/topics/': '/topics/', '/origins/': '/origins/', // pages the new site already serves
};
const live = new Set([...itemIdByPath.keys(), ...Object.values(STATIC_PAGES)]);
for (const row of db.prepare('SELECT path FROM people').all()) live.add(row.path);
for (const row of db.prepare('SELECT path FROM series').all()) live.add(row.path);
const termRows = db.prepare('SELECT id, taxonomy, slug, merged_into_id FROM terms').all();
const termBySlug = new Map(termRows.map((t) => [`${t.taxonomy}:${t.slug}`, t]));
const termById = new Map(termRows.map((t) => [t.id, t]));
for (const t of termRows) if (!t.merged_into_id && (t.taxonomy === 'tag' || t.taxonomy === 'category')) live.add(`/${t.taxonomy}/${t.slug}/`);

const redirect = (from, to, code, reason, needsReview = false) => {
  db.prepare('INSERT OR REPLACE INTO redirects (from_path, to_path, code, reason, needs_review, created_at) VALUES (?,?,?,?,?,?)')
    .run(from, to, code, reason, needsReview ? 1 : 0, NOW);
  if (needsReview) review.redirectsReview.push(`${from} → ${to ?? '(410 gone)'}  [${reason}]`);
};

// Retirements named in the proposal.
redirect('/donor-dashboard/', '/donate/', 301, 'retired-give-dashboard');
redirect('/tag/partner/', '/episodes/', 301, 'retired-partner-tier');
redirect('/wp-login.php', '/', 301, 'retired-login');
redirect('/wp-admin/', '/admin/', 302, 'retired-login');
redirect('/login/', '/', 301, 'retired-login');

// Merged terms.
for (const t of termRows) {
  if (!t.merged_into_id || !['tag', 'category'].includes(t.taxonomy)) continue;
  const c = termById.get(t.merged_into_id);
  redirect(`/${t.taxonomy}/${t.slug}/`, `/${c.taxonomy}/${c.slug}/`, 301, 'merged-term');
}

// Rank Math redirects: Anabaptist Perspectives' own rules, exported from wp-admin.
// Exact sources use the URL the live site finally lands on (redirect-finals.json), since
// many Rank Math targets only resolve through WordPress slug guessing. Sources that 404
// today are recovered by matching their words against item slugs, and flagged for review.
const rankMath = readJson(join(ADMIN, 'rankmath-redirects.json'), { redirects: [] }).redirects;
const finals = readJson(join(SNAP, 'redirect-finals.json'), { finals: {} }).finals;
const siteHost = new URL(SITE).host;
const localPath = (url) => { try { const u = new URL(url, SITE); return u.host === siteHost ? pathOf(u.href) : null; } catch { return null; } };
const safeDecode = (s) => { try { return decodeURIComponent(s); } catch { return s; } };
const sourcePath = (pattern) => pathOf(`/${safeDecode(pattern).trim().replace(/^\/+/, '')}`);
const STOP = new Set(['a', 'an', 'the', 'of', 'for', 'to', 'in', 'on', 'and', 'is', 'at', 'by', 'with', 'from', 'ask', 'anabaptist', 'perspectives', 'anything', 'episode', 'episodes', 'essays', 'series']);
const words = (s) => safeDecode(s).toLowerCase().split(/[^a-z0-9]+/).filter((w) => w && !STOP.has(w));
const fuzzyPool = [...itemIdByPath.keys(), ...db.prepare('SELECT path FROM series').all().map((r) => r.path)].map((p) => ({ p, w: new Set(words(p)) }));
function fuzzy(path) {
  const want = [...new Set(words(path))];
  if (want.length === 1) { // one distinctive word: only a slug made of exactly that word
    const exact = fuzzyPool.filter((c) => c.w.size === 1 && c.w.has(want[0]));
    return want[0].length >= 6 && exact.length === 1 ? exact[0].p : null;
  }
  if (!want.length) return null;
  const scored = fuzzyPool.map((c) => ({ p: c.p, hit: want.filter((w) => c.w.has(w)).length, size: c.w.size }))
    .filter((c) => c.hit / want.length >= 0.75 && c.hit >= 2)
    .sort((a, b) => b.hit - a.hit || a.size - b.size);
  if (!scored.length || (scored[1] && scored[1].hit === scored[0].hit && scored[1].size === scored[0].size)) return null;
  return scored[0].p;
}
const rmStmt = db.prepare('INSERT OR IGNORE INTO redirects (from_path, match, to_path, code, reason, needs_review, hits, created_at) VALUES (?,?,?,?,?,?,?,?)');
review.rankMath = { exact: 0, regex: 0, recovered: [], dead: [], shadowed: [] };
for (const r of rankMath) {
  const code = r.code === 307 || r.code === 302 ? 302 : 301;
  for (const s of r.sources) {
    if (s.comparison !== 'exact') {
      const body = s.comparison === 'contains' ? `.*${s.pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}.*` : s.pattern.replace(/^\^|\$$/g, '').replace(/\(\.\*\)/g, '(.*?)');
      if (r.to.startsWith('https://episodes/')) { review.rankMath.dead.push(`${s.pattern} (${s.comparison}) → ${r.to}  [broken target, skipped]`); continue; }
      const u = new URL(r.to, SITE);
      const target = u.host === siteHost ? (u.pathname.endsWith('/') ? u.pathname : `${u.pathname}/`) : r.to;
      rmStmt.run(`^/(?:${body})/?$`, 'regex', target, code, 'rankmath-regex', 0, r.hits, NOW);
      review.rankMath.regex++;
      continue;
    }
    const from = sourcePath(s.pattern);
    if (live.has(from)) { review.rankMath.shadowed.push(`${from} is a live page in the new site; Rank Math sent it to ${r.to}`); continue; }
    const fin = finals[s.pattern];
    let to = localPath(r.to) === null ? r.to : null; // external targets stay as they are
    let reason = 'rankmath', needsReview = false;
    if (!to && fin?.status === 200) to = localPath(fin.final) ?? fin.final;
    if (to && localPath(to) !== null && !live.has(localPath(to))) to = null; // lands somewhere the new site won't have
    if (!to) {
      const guess = fuzzy(from) || fuzzy(localPath(r.to) || '');
      if (guess) { to = guess; reason = 'rankmath-recovered'; needsReview = true; review.rankMath.recovered.push(`${from} → ${guess}  (${r.hits} hits; 404s today)`); }
      else if (/^\/updates\//.test(localPath(r.to) || '')) { to = '/'; reason = 'retired-supporters-update'; needsReview = true; review.rankMath.dead.push(`${from} → / (${r.hits} hits; supporters update, retired)`); }
      else {
        const hub = (localPath(r.to) || '').match(/^\/(episodes|essays|series|people)\//)?.[0] || '/';
        to = hub; reason = 'rankmath-dead-target'; needsReview = true;
        review.rankMath.dead.push(`${from} → ${hub}  (${r.hits} hits; Rank Math target ${localPath(r.to) || r.to} no longer exists)`);
      }
    }
    const res = rmStmt.run(from, 'exact', localPath(to) ?? to, code, reason, needsReview ? 1 : 0, r.hits, NOW);
    if (res.changes) review.rankMath.exact++;
  }
}

// Every crawled URL must resolve: live, static, or redirected.
const sitemapPaths = snap('sitemap-urls').map((u) => pathOf(u)).filter(Boolean);
const crawledPaths = [...new Set([...(crawl.pages || []).map((p) => p.path).filter(Boolean), ...sitemapPaths])];
const redirectFrom = () => new Set(db.prepare('SELECT from_path FROM redirects').all().map((r) => r.from_path));
let redirected = redirectFrom();
const regexRules = db.prepare("SELECT from_path FROM redirects WHERE match='regex'").all().map((r) => new RegExp(r.from_path));
for (const raw of crawledPaths) {
  const p = raw.endsWith('/') || raw.includes('?') ? raw : `${raw}/`;
  if (live.has(p) || redirected.has(p) || regexRules.some((re) => re.test(p))) continue;
  let m;
  if (STATIC_PAGES[p]) { redirect(p, STATIC_PAGES[p], 301, 'static-page'); continue; }
  if ((m = p.match(/^\/supporters_update\/[^/]+\/$/))) { redirect(p, '/', 301, 'retired-supporters-update', true); continue; }
  if ((m = p.match(/^\/people\/([^/]+)\/$/))) { redirect(p, '/people/', 301, 'person-not-imported', true); continue; }
  if ((m = p.match(/^\/(tag|category)\/([^/]+)\/$/))) {
    const t = termBySlug.get(`${m[1]}:${m[2]}`);
    if (!t) { redirect(p, m[1] === 'tag' ? '/episodes/' : '/episodes/', 301, 'term-not-found', true); continue; }
  }
  if ((m = p.match(/^\/(episodes|essays)\/(\d+)\/$/))) {
    const wpType = m[1] === 'episodes' ? 'episode' : 'post';
    const row = db.prepare('SELECT path FROM items WHERE wp_type=? AND wp_id=?').get(wpType, +m[2]);
    if (row) { redirect(p, row.path, 301, 'numeric-id-url'); continue; }
  }
  if ((m = p.match(/^\/([^/]+)\/$/))) {
    const junk = /-\d+$|backup|^\d+-\d+$|^dashboard$|^partner/.test(m[1]);
    redirect(p, '/', 301, junk ? 'wp-junk-page' : 'wp-page-unmapped', true);
    continue;
  }
  review.uncovered.push(p);
}

// Collapse chains (A → B → C becomes A → C) and drop rules that point at themselves.
const exactRules = new Map(db.prepare("SELECT from_path, to_path FROM redirects WHERE match='exact'").all().map((r) => [r.from_path, r.to_path]));
review.chains = 0;
for (const [from, to] of exactRules) {
  let final = to, hops = 0;
  while (final && exactRules.has(final) && hops < 10) { final = exactRules.get(final); hops++; }
  if (final === from || hops >= 10) {
    db.prepare('DELETE FROM redirects WHERE from_path=?').run(from);
    review.redirectsReview.push(`${from} → (removed: redirect loop)`);
  } else if (hops) {
    db.prepare('UPDATE redirects SET to_path=? WHERE from_path=?').run(final, from);
    review.chains++;
  }
}
redirected = redirectFrom();

// ---------- archive of WordPress pages and supporters updates ----------
const destination = (p) => (live.has(p) ? p : db.prepare("SELECT to_path FROM redirects WHERE from_path=?").get(p)?.to_path ?? null);
const archive = db.prepare('INSERT OR REPLACE INTO archived_pages (path, wp_type, wp_id, title, html, published_at, modified_at, disposition, now_at) VALUES (?,?,?,?,?,?,?,?,?)');
review.archived = { rebuilt: 0, retired: 0, junk: 0 };
for (const [wpType, rows] of [['page', pages], ['supporters_update', snap('supporters_update')]]) {
  for (const p of rows) {
    if (p.status !== 'publish') continue;
    const path = pathOf(p.link);
    let now = destination(path);
    if (!now) { redirect(path, '/', 301, wpType === 'page' ? 'wp-page-unmapped' : 'retired-supporters-update', true); now = '/'; }
    const disposition = wpType === 'page' && live.has(path) ? 'rebuilt'
      : wpType === 'page' && /-\d+\/$|backup|^\/\d+-\d+\/$|dashboard|^\/dev-|test|register-flow|slider-pages|follw2/.test(path) ? 'junk' : 'retired';
    archive.run(path, wpType, p.id, decode(p.title?.rendered || ''), p.content?.rendered || '', iso(p.date_gmt) || p.date || null, iso(p.modified_gmt), disposition, now);
    review.archived[disposition]++;
  }
}

db.exec('COMMIT');

// ---------- report ----------
const count = (sql, ...args) => db.prepare(sql).get(...args).n;
const byType = db.prepare("SELECT type, status, COUNT(*) n FROM items GROUP BY type, status ORDER BY type, status").all();
const peopleCats = db.prepare('SELECT role_category, COUNT(*) n FROM people GROUP BY role_category').all();
const missingPeople = [...review.missingPeople.entries()];
// Published staff titles from docs/BRAND.md section 3 (S10, About page).
const BRAND_TITLES = { 'Marlin Sommers': 'Executive Director', 'Jaran Miller': 'Co-founder & Editorial Director', 'Reagan Schrock': 'Co-founder & Podcast Host', 'Joshua Bear': 'Communications Director', 'Carl Yoder': 'Media Editor', 'Vaschel Miller': 'Secretary' };
const staffTitleDiffs = db.prepare("SELECT name, role_title FROM people WHERE role_category='staff'").all()
  .filter((r) => BRAND_TITLES[r.name] && BRAND_TITLES[r.name] !== r.role_title)
  .map((r) => `${r.name}: WordPress says "${r.role_title || '(blank)'}", BRAND.md says "${BRAND_TITLES[r.name]}"`);
const list = (arr, max = 400) => (arr.length ? arr.slice(0, max).map((x) => `- ${x}`).join('\n') + (arr.length > max ? `\n- …and ${arr.length - max} more` : '') : '- None');

// ---------- media files (copied from the old site by fetch-media.mjs) ----------
// Every library file gets a media row. Each downloaded file gets an r2_key (its key in
// the site's storage bucket), and every old file URL in any text column becomes
// /media/<id>. media.url keeps the original address for reference.
const mediaManifest = readJson(join(ROOT, 'migration', 'media', 'manifest.json'), null);
review.media = { rows: 0, copied: 0, megabytes: 0, rewritten: 0, failed: [] };
if (mediaManifest) {
  for (const m of mediaList) if (!isExcluded(m.source_url)) mediaFromWp(m.id);
  const idByUrl = new Map(db.prepare('SELECT id, url FROM media WHERE url IS NOT NULL').all().map((r) => [r.url, r.id]));
  const setKey = db.prepare('UPDATE media SET r2_key=?, mime=COALESCE(NULLIF(mime, \'\'), ?) WHERE id=?');
  for (const [url, f] of Object.entries(mediaManifest.files)) {
    if (f.status !== 200) { review.media.failed.push(`${url}  (${f.status}; linked from ${f.from})`); continue; }
    let id = idByUrl.get(url);
    if (!id) {
      id = `med_url_${createHash('sha1').update(url).digest('hex').slice(0, 12)}`;
      insert('media', { id, url, mime: f.mime, created_at: NOW });
      idByUrl.set(url, id);
    }
    const ext = (new URL(url).pathname.match(/\.[a-z0-9]{2,5}$/i)?.[0] || '').toLowerCase();
    setKey.run(`migrated/${id}${ext}`, f.mime, id);
    review.media.copied++;
    review.media.megabytes += f.bytes / 1e6;
  }
  const toLocal = (text) => text.replace(FILE_URL, (u) => {
    const id = mediaManifest.files[u]?.status === 200 ? idByUrl.get(u) : null;
    return id ? `/media/${id}` : u;
  });
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT IN ('media', 'redirects')").all().map((r) => r.name);
  for (const table of tables) {
    const cols = db.prepare(`PRAGMA table_info(${table})`).all().filter((c) => /TEXT/i.test(c.type)).map((c) => c.name);
    for (const col of cols) {
      const rows = db.prepare(`SELECT rowid AS rid, ${col} AS v FROM ${table} WHERE ${col} LIKE '%anabaptist%'`).all();
      const update = db.prepare(`UPDATE ${table} SET ${col}=? WHERE rowid=?`);
      for (const r of rows) {
        const next = toLocal(r.v);
        if (next !== r.v) { update.run(next, r.rid); review.media.rewritten++; }
      }
    }
  }
  review.media.rows = count('SELECT COUNT(*) n FROM media');
  review.media.leftOnOldHost = count("SELECT COUNT(*) n FROM media WHERE r2_key IS NULL");
}

const report = `# Migration review: WordPress to Stage 1 schema

Generated ${NOW} by \`scripts/wp-import/transform.mjs\`. Re-running the fetch and transform regenerates this file.

This is a test build in \`migration/out/ap-v2.sqlite\`. Nothing here touches the live site or WordPress.

## What was built

| Content | Count |
|---|---|
${byType.map((r) => `| ${r.type} (${r.status}) | ${r.n} |`).join('\n')}
| People | ${count('SELECT COUNT(*) n FROM people')} (${peopleCats.map((r) => `${r.role_category} ${r.n}`).join(', ')}) |
| Series | ${count('SELECT COUNT(*) n FROM series')} |
| Tags / categories / seasons (canonical) | ${count("SELECT COUNT(*) n FROM terms WHERE taxonomy='tag' AND merged_into_id IS NULL")} / ${count("SELECT COUNT(*) n FROM terms WHERE taxonomy='category' AND merged_into_id IS NULL")} / ${count("SELECT COUNT(*) n FROM terms WHERE taxonomy='season' AND merged_into_id IS NULL")} |
| People linked to items | ${count('SELECT COUNT(*) n FROM item_people')} links |
| Items with MP3 audio | ${count("SELECT COUNT(*) n FROM items WHERE mp3_url<>''")} episodes, ${count("SELECT COUNT(*) n FROM items WHERE narration_audio_url<>''")} essay narrations |
| Transcripts available from Captivate | ${count('SELECT COUNT(*) n FROM transcripts')} |
| Origins | ${count('SELECT COUNT(*) n FROM origins_locations')} locations, ${count('SELECT COUNT(*) n FROM origins_gallery')} gallery images, ${count('SELECT COUNT(*) n FROM origins_timeline')} timeline entries |
| Redirects | ${count('SELECT COUNT(*) n FROM redirects')} (${count('SELECT COUNT(*) n FROM redirects WHERE needs_review=1')} need review) |
| Rank Math redirects kept | ${review.rankMath.exact} exact, ${review.rankMath.regex} pattern rules; ${review.rankMath.recovered.length} recovered from 404s (confirm), ${review.rankMath.dead.length} still without a match |
| SEO from Rank Math | ${review.seo.titles} custom titles, ${review.seo.descriptions} meta descriptions on items |
| Archived WordPress pages | ${count('SELECT COUNT(*) n FROM archived_pages')} (${review.archived.rebuilt} rebuilt as static pages, ${review.archived.retired} retired, ${review.archived.junk} junk). Kept for reference, not public |
| Media | ${mediaManifest ? `${review.media.rows} files; ${review.media.copied} copied (${review.media.megabytes.toFixed(0)} MB) to \`migration/media/\` for the site bucket; ${review.media.leftOnOldHost} still on the old host; ${review.media.rewritten} text fields now use /media/ links` : 'not copied yet (run fetch-media.mjs)'} |
| Old URLs checked (sitemaps + crawl) | ${crawledPaths.length}, of which ${review.uncovered.length} have no destination yet |

## Decisions needed from Anabaptist Perspectives

### 1. Duplicate episode codes (${review.duplicateCodes.length})

Codes drive numbering, sorting and the phone line, so each must be unique. The older item kept the code; the newer one has no code until this is resolved.

${list(review.duplicateCodes.map((d) => `**${d.code}**: kept on ${d.kept}; cleared on ${d.cleared}`))}

### 2. Episodes with no code (${review.noCode.length})

${list(review.noCode)}

### 3. Codes with an unusual prefix (${review.unusualPrefix.length})

Numeric codes became "episode", P "partner episode", DS "series lecture". These became "other series". Confirm the type for each.

${list(review.unusualPrefix)}

### 4. Origins episodes need codes (${review.originsNoCode.length})

${list(review.originsNoCode)}

### 5. Merged duplicates (${review.mergedTerms.length})

Each merged item's old URL redirects to the one it was merged into.

${list(review.mergedTerms.map((m) => `${m.taxonomy}: ${m.from} merged into ${m.into}`))}

### 6. Terms to confirm or retire

${list(review.flaggedTerms)}

### 7. Staff titles that differ from BRAND.md (${staffTitleDiffs.length})

WordPress profiles were imported as they are. BRAND.md (section 3) lists the published titles.

${list(staffTitleDiffs)}

### 8. Titles containing em dashes (${review.emDashTitles.length})

BRAND.md says no em dashes. Titles were imported unchanged. Decide whether to edit them; URLs will not change.

${list(review.emDashTitles)}

### 9. Redirects needing a destination (${review.redirectsReview.length})

These currently send to a safe default. Pick the right destination for each.

${list(review.redirectsReview)}

### 10. Old redirects that already 404 on the live site

Rank Math sends these to slugs that no longer exist, so they 404 today. Matched by the words in the slug: confirm each match (${review.rankMath.recovered.length}).

${list(review.rankMath.recovered)}

No confident match, currently sent to their old target or the home page (${review.rankMath.dead.length}):

${list(review.rankMath.dead)}

Rank Math rules for paths that are live pages in the new site, so the page wins (${review.rankMath.shadowed.length}):

${list(review.rankMath.shadowed)}

### 11. Custom SEO titles on pages that are not content items (${review.seo.nonItemCustomTitles.length})

These pages are rebuilt by hand; carry the title over if it still fits.

${list(review.seo.nonItemCustomTitles)}

### 12. Unpublished WordPress items (${review.unpublished.length})

Imported as drafts, scheduled or unpublished, with temporary \`/drafts/\` URLs.

${list(review.unpublished)}

Unpublished pages not imported (static pages are rebuilt by hand):

${list(review.skippedUnpublishedPages)}

## Data gaps (no decision needed, work to do)

### Published episodes with no audio match (${review.noAudio.length})

The public Captivate feed only carries the newest episodes. Captivate account access or an export will fill these.

${list(review.noAudio, 60)}

### People referenced but not found (${missingPeople.length})

${list(missingPeople.map(([id, refs]) => `WordPress user ${id}: ${refs.length} reference(s), e.g. ${refs[0]}`))}

### People without a bio or photo

- No bio: ${count("SELECT COUNT(*) n FROM people WHERE bio_html=''")} of ${count('SELECT COUNT(*) n FROM people')}
- No photo: ${count('SELECT COUNT(*) n FROM people WHERE photo_media_id IS NULL')} of ${count('SELECT COUNT(*) n FROM people')}

### Items in more than one series (${review.multiSeries.length})

${list(review.multiSeries)}

### Media files that could not be copied (${review.media.failed.length})

Most are image sizes WordPress no longer has. Content that links to them keeps the old URL until fixed.

${list(review.media.failed)}

### Media library files never copied

Eight CSV files (donation imports, subscriber lists, two spreadsheets) are left out on purpose. They are publicly downloadable on the old media host today and should be deleted there.

### Old URLs with no destination (${review.uncovered.length})

${list(review.uncovered)}

### Not yet included

- Rank Math redirect added by hand but never exported: one rule whose source had a query string (0 hits).
- Phone line flags (\`phone_line\`): all off until AP says which items belong on the line.
- Clips and parent/child links: WordPress has no clips yet.
`;
writeFileSync(join(OUT, 'review.md'), report);

console.log(`Built ${DB_FILE}`);
console.log(`Review: ${join(OUT, 'review.md')}`);
console.table(byType);
console.log({
  people: count('SELECT COUNT(*) n FROM people'), redirects: count('SELECT COUNT(*) n FROM redirects'),
  duplicateCodes: review.duplicateCodes.length, uncoveredUrls: review.uncovered.length, missingPeople: missingPeople.length,
});
db.close();
