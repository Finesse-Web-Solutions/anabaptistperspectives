import { normalizePath, termsByPath, type ContentRecord } from "./catalog";

/**
 * What one page needs from the catalog. The loader used to send every record to every
 * page (about 680 KB of HTML each); this keeps each page to the records it shows.
 */
export type PageView = {
  /** Records this page renders, in catalog order (newest first). */
  records: ContentRecord[];
  /** For archive pages: how many records are in scope before paging. */
  total: number;
  /** Record count per term path, for the home page and /topics/. */
  termCounts: Record<string, number>;
  articleHtml: string;
  /** Origin of the current request, for canonical and social URLs. */
  origin: string;
};

export const PAGE_SIZE = 24;
export const archiveTypes: Record<string, ContentRecord["type"]> = { "/episodes/": "episode", "/essays/": "essay", "/videos/": "video", "/resources/": "resource" };
const archiveBases = new Set([...Object.keys(archiveTypes), "/library/"]);
/** Old WordPress duplicates; each one redirects to its real page. */
export const aliases: Record<string, string> = { "/team/": "/about/", "/about-2/": "/about/", "/follw2/": "/follow/", "/partners/": "/donate/" };

export function resolvePath(pathname: string) {
  const normalized = normalizePath(pathname);
  return aliases[normalized] || normalized;
}
export function archiveBase(path: string) { return path.replace(/page\/\d+\/$/, ""); }
export function pageNumber(path: string) { return Number(path.match(/\/page\/(\d+)\/$/)?.[1] || 1); }
export function isArchive(base: string) { return archiveBases.has(base) || termsByPath.has(base); }

/** Records an archive lists before any visitor filters. */
export function inArchive(record: ContentRecord, base: string) {
  const kind = archiveTypes[base];
  return kind ? record.type === kind : base === "/library/" || record.terms.includes(base);
}

/** Card fields only: archives and search need no audio, video or file links. */
export function cardRecord(record: ContentRecord): ContentRecord {
  return { ...record, excerpt: record.excerpt.length > 300 ? record.excerpt.slice(0, 300) + "…" : record.excerpt, youtube: "", audio: "", video: "", file: "" };
}

function countTerms(records: ContentRecord[]) {
  const counts: Record<string, number> = {};
  for (const record of records) for (const term of record.terms) counts[term] = (counts[term] || 0) + 1;
  return counts;
}

export function selectView(all: ContentRecord[], pathname: string, articleHtml: string, origin: string): PageView {
  const path = resolvePath(pathname);
  const view: PageView = { records: [], total: 0, termCounts: {}, articleHtml, origin };
  if (path === "/") {
    const episodes = all.filter(record => record.type === "episode" && !record.premium).slice(0, 4);
    const essays = all.filter(record => record.type === "essay" && !record.premium).slice(0, 3);
    return { ...view, records: [...episodes, ...essays], termCounts: countTerms(all) };
  }
  const record = all.find(item => item.path === path);
  if (record) {
    const related = all.filter(other => other.id !== record.id && other.terms.some(term => record.terms.includes(term))).slice(0, 3).map(cardRecord);
    return { ...view, records: [record, ...related] };
  }
  const base = archiveBase(path);
  if (isArchive(base)) {
    const scoped = all.filter(item => inArchive(item, base));
    const page = pageNumber(path);
    return { ...view, total: scoped.length, records: scoped.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE).map(cardRecord) };
  }
  if (path === "/topics/") return { ...view, termCounts: countTerms(all) };
  if (path === "/episodelist/") return { ...view, records: all.filter(item => item.type === "episode" && /^\d+$/.test(item.number) && !item.premium).map(item => ({ ...cardRecord(item), excerpt: "", image: "", alt: "", author: "", topics: [], terms: [] })) };
  return view;
}
