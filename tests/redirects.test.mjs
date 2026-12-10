import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { countHit, findRedirect, pathCandidates, resetRedirectCache, resolveTarget } from '../worker/redirects.js';

// A D1-shaped wrapper over node:sqlite, like the other backend tests.
function d1(db) {
  return { prepare(sql) {
    const run = (args) => ({
      async all() { return { results: db.prepare(sql).all(...args) }; },
      async first() { return db.prepare(sql).get(...args) || null; },
      async run() { return db.prepare(sql).run(...args); },
    });
    return { bind: (...args) => run(args), ...run([]) };
  } };
}

function v2() {
  const db = new DatabaseSync(':memory:');
  db.exec(fs.readFileSync('db/v2/schema.sql', 'utf8'));
  const add = db.prepare('INSERT INTO redirects (from_path, match, to_path, code, reason, created_at) VALUES (?,?,?,?,?,?)');
  const rows = [
    ['/septuagint/', 'exact', '/episodes/the-septuagint/', 301, 'rankmath'],
    ['/wp-login.php', 'exact', '/', 301, 'retired-login'],
    ["/selling-dad's-farm/", 'exact', '/episodes/', 301, 'rankmath'],
    ['/about-backup/', 'exact', null, 410, 'wp-junk-page'],
    ['/staffdocs/', 'exact', 'https://example.sharepoint.com/:f:/s/Staff/abc?e=1', 301, 'rankmath'],
    ['/about-video/', 'exact', 'https://youtu.be/abc', 302, 'rankmath'],
    ['^/(?:episode/(.*?))/?$', 'regex', '/episodes/$1/', 301, 'rankmath-regex'],
    ['^/(?:(.*?)/true)/?$', 'regex', '/$1/', 301, 'rankmath-regex'],
    ['^/(?:user/(.*?))/?$', 'regex', '/people/$1/', 301, 'rankmath-regex'],
  ];
  for (const r of rows) add.run(...r, '2026-12-10');
  return { db, env: d1(db) };
}

const at = (path) => new URL(path, 'https://anabaptistperspectives.org');
beforeEach(() => resetRedirectCache());

test('exact rules match with or without the trailing slash, encoded or not, any case', async () => {
  const { env } = v2();
  for (const path of ['/septuagint/', '/septuagint', '/Septuagint/', '/wp-login.php', '/selling-dad%27s-farm/']) {
    const hit = await findRedirect(env, at(path));
    assert.ok(hit?.location, `no redirect for ${path}`);
    assert.equal(hit.code, 301);
  }
  assert.equal((await findRedirect(env, at('/septuagint'))).location, 'https://anabaptistperspectives.org/episodes/the-septuagint/');
});

test('regex rules fill captures, and exact rules win over them', async () => {
  const { env } = v2();
  assert.equal((await findRedirect(env, at('/episode/the-apocrypha/'))).location, 'https://anabaptistperspectives.org/episodes/the-apocrypha/');
  assert.equal((await findRedirect(env, at('/user/joshua-good'))).location, 'https://anabaptistperspectives.org/people/joshua-good/');
  assert.equal((await findRedirect(env, at('/essays/following-jesus/true/'))).location, 'https://anabaptistperspectives.org/essays/following-jesus/');
  assert.equal(await findRedirect(env, at('/nothing-here/')), null);
});

test('query strings carry over to local targets and external targets keep their own', async () => {
  const { env } = v2();
  assert.equal((await findRedirect(env, at('/septuagint/?utm_source=x'))).location, 'https://anabaptistperspectives.org/episodes/the-septuagint/?utm_source=x');
  assert.equal((await findRedirect(env, at('/staffdocs'))).location, 'https://example.sharepoint.com/:f:/s/Staff/abc?e=1');
  const video = await findRedirect(env, at('/about-video/'));
  assert.equal(video.code, 302);
  assert.equal(video.location, 'https://youtu.be/abc');
});

test('retired URLs return 410 and missing tables fall through quietly', async () => {
  const { env } = v2();
  assert.deepEqual(await findRedirect(env, at('/about-backup/')), { code: 410, from: '/about-backup/' });
  resetRedirectCache();
  const empty = d1(new DatabaseSync(':memory:'));
  assert.equal(await findRedirect(empty, at('/septuagint/')), null);
  assert.equal(await findRedirect(undefined, at('/septuagint/')), null);
});

test('crafted paths can never redirect off the site', async () => {
  const { env } = v2();
  for (const path of ['//evil.example/true', '/%2F%2Fevil.example/true', '/episode//evil.example', '/\\evil.example/true']) {
    const hit = await findRedirect(env, at(path));
    if (hit?.location) assert.equal(new URL(hit.location).origin, 'https://anabaptistperspectives.org', `${path} left the site: ${hit.location}`);
  }
  assert.equal(resolveTarget('//evil.example/', at('/x/')), null);
  assert.equal(resolveTarget('/\\evil.example/', at('/x/')), null);
  assert.equal(resolveTarget('javascript:alert(1)', at('/x/')), null);
  assert.equal(resolveTarget('/x/', at('/x/')), null, 'a rule that points at itself is ignored');
});

test('hits are counted per rule', async () => {
  const { db, env } = v2();
  await countHit(env, '/septuagint/');
  await countHit(env, '/septuagint/');
  assert.equal(db.prepare("SELECT hits FROM redirects WHERE from_path='/septuagint/'").get().hits, 2);
});

test('every redirect produced by the migration resolves to a safe on-site or https target', async (t) => {
  const file = 'migration/out/ap-v2.sqlite';
  if (!fs.existsSync(file)) return t.skip('run scripts/wp-import/transform.mjs first');
  const env = d1(new DatabaseSync(file, { readOnly: true }));
  const rows = new DatabaseSync(file, { readOnly: true }).prepare("SELECT from_path, code FROM redirects WHERE match='exact' AND from_path NOT LIKE '%?%'").all();
  for (const row of rows) {
    const hit = await findRedirect(env, at(row.from_path));
    assert.ok(hit, `no match for ${row.from_path}`);
    if (row.code !== 410) assert.match(hit.location, /^https:\/\//, row.from_path);
  }
  assert.ok(pathCandidates(at('/A%2Cb')).includes('/a,b/'));
});
