// Old-URL redirects from the `redirects` table (db/v2/schema.sql).
// Called only after the site has no page at the requested path, so live pages always win
// and ordinary page views never touch this table.
//
// Lookup order: exact rules (several spellings of the path), then regex rules in
// longest-pattern-first order. Regex targets may use $1..$9. Local targets must stay on
// this site, so a crafted path can never turn a rule into an open redirect.

const RULE_TTL_MS = 5 * 60 * 1000;
let regexCache = { at: 0, rules: null, missing: false };

/** Clears the per-isolate rule cache (tests, and after editing redirects in Studio). */
export function resetRedirectCache() { regexCache = { at: 0, rules: null, missing: false }; }

const isMissingTable = (error) => /no such table/i.test(String(error?.message || error));

/** The spellings an old URL may have been stored under, most literal first. */
export function pathCandidates(url) {
  const raw = url.pathname;
  let decoded = raw;
  try { decoded = decodeURIComponent(raw); } catch { /* keep the raw form */ }
  const out = [];
  const add = (p) => { if (p && !out.includes(p)) out.push(p); };
  if (url.search) add(raw + url.search);
  for (const p of [raw, decoded, decoded.toLowerCase()]) {
    add(p);
    add(p.endsWith('/') ? p.replace(/\/+$/, '') || '/' : `${p}/`);
  }
  return out;
}

async function regexRules(db, now) {
  if (regexCache.at && now - regexCache.at < RULE_TTL_MS) return regexCache.missing ? null : regexCache.rules;
  try {
    const { results } = await db.prepare("SELECT from_path, to_path, code FROM redirects WHERE match = 'regex'").all();
    const rules = [];
    for (const row of results || []) {
      try { rules.push({ ...row, re: new RegExp(row.from_path) }); } catch { /* skip an invalid pattern */ }
    }
    rules.sort((a, b) => b.from_path.length - a.from_path.length);
    regexCache = { at: now, rules, missing: false };
    return rules;
  } catch (error) {
    if (!isMissingTable(error)) throw error;
    regexCache = { at: now, rules: null, missing: true };
    return null;
  }
}

/** Builds the Location for a rule, or null when the target would leave the site. */
export function resolveTarget(target, url, captures = []) {
  if (!target) return null;
  const filled = target.replace(/\$(\d)/g, (_, n) => captures[+n] ?? '');
  let next;
  try { next = new URL(filled, url.origin); } catch { return null; }
  const local = filled.startsWith('/');
  if (local && (next.origin !== url.origin || filled.startsWith('//'))) return null;
  if (!/^https?:$/.test(next.protocol)) return null;
  if (url.search && !next.search) next.search = url.search; // keep tracking parameters
  if (local) next.pathname = next.pathname.replace(/\/{2,}/g, '/');
  if (next.href === url.href) return null; // never redirect to itself
  return next.href;
}

/**
 * Returns { location, code, from } for the request, { code: 410 } for a retired URL,
 * or null when no rule matches or the table does not exist yet.
 */
export async function findRedirect(db, url, now = Date.now()) {
  if (!db) return null;
  if (regexCache.missing && now - regexCache.at < RULE_TTL_MS) return null;
  const candidates = pathCandidates(url);
  let row;
  try {
    row = await db.prepare(
      `SELECT from_path, to_path, code FROM redirects WHERE match = 'exact' AND from_path IN (${candidates.map(() => '?').join(',')})`,
    ).bind(...candidates).all().then((r) => {
      const rows = r.results || [];
      return candidates.map((c) => rows.find((x) => x.from_path === c)).find(Boolean);
    });
  } catch (error) {
    if (!isMissingTable(error)) throw error;
    regexCache = { at: now, rules: null, missing: true };
    return null;
  }
  if (row) {
    if (row.code === 410) return { code: 410, from: row.from_path };
    const location = resolveTarget(row.to_path, url);
    return location ? { location, code: row.code, from: row.from_path } : null;
  }
  const rules = await regexRules(db, now);
  for (const rule of rules || []) {
    const m = url.pathname.match(rule.re);
    if (!m) continue;
    if (rule.code === 410) return { code: 410, from: rule.from_path };
    const location = resolveTarget(rule.to_path, url, m);
    if (location) return { location, code: rule.code, from: rule.from_path };
  }
  return null;
}

/** Adds one to the rule's hit count without delaying the response. */
export function countHit(db, from, ctx) {
  const work = db.prepare('UPDATE redirects SET hits = hits + 1 WHERE from_path = ?').bind(from).run().catch(() => {});
  if (ctx?.waitUntil) ctx.waitUntil(work);
  return work;
}
