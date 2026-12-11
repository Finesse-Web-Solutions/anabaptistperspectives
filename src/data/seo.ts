import type { ContentRecord } from "./catalog";

export const SITE_NAME = "Anabaptist Perspectives";
/** Shared when a page has no picture of its own: logo and Vision on white, 1200×630. */
const DEFAULT_IMAGE = { url: "/assets/share-default.png", width: 1200, height: 630, alt: "Anabaptist Perspectives: Using digital media to encourage allegiance to Jesus’ sacrificial kingdom." };
/** Search results show about 60 characters of a title; past that the site name is dropped rather than cut off. */
const TITLE_LIMIT = 60;

type HeadInput = {
  /** Origin of the request, so canonicals follow whichever domain serves the site. */
  origin: string;
  path: string;
  title: string;
  description: string;
  image?: string;
  record?: ContentRecord;
  home?: boolean;
};

const absolute = (origin: string, url: string) => (url.startsWith("/") ? origin + url : url);
/** Cut at a word boundary; search results show about 160 characters of a description. */
const clip = (text: string, max = 160) => {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= max) return clean;
  const cut = clean.slice(0, max - 1);
  return cut.slice(0, cut.lastIndexOf(" ") > max * 0.6 ? cut.lastIndexOf(" ") : cut.length).replace(/[\s,;:.]+$/, "") + "…";
};

/** Canonical link, Open Graph, Twitter and schema.org tags for one page. */
export function seoHead({ origin, path, title, description, image, record, home }: HeadInput) {
  const url = origin + path;
  const suffixed = `${title} · ${SITE_NAME}`;
  const fullTitle = home ? `${SITE_NAME}: ${title}` : suffixed.length <= TITLE_LIMIT ? suffixed : title;
  const summary = clip(description);
  const social = clip(description, 300);
  const picture = absolute(origin, image || DEFAULT_IMAGE.url);
  const organization = { "@type": "Organization", "@id": `${origin}/#organization`, name: SITE_NAME, url: `${origin}/`, logo: `${origin}/assets/logo.svg` };
  const meta: Array<Record<string, unknown>> = [
    { title: fullTitle },
    { name: "description", content: summary },
    { property: "og:site_name", content: SITE_NAME },
    { property: "og:type", content: record ? "article" : "website" },
    { property: "og:title", content: home ? SITE_NAME : title },
    { property: "og:description", content: social },
    { property: "og:url", content: url },
    { name: "twitter:card", content: "summary_large_image" },
    { name: "twitter:title", content: home ? SITE_NAME : title },
    { name: "twitter:description", content: social },
  ];
  meta.push({ property: "og:image", content: picture }, { name: "twitter:image", content: picture });
  if (!image) meta.push({ property: "og:image:width", content: String(DEFAULT_IMAGE.width) }, { property: "og:image:height", content: String(DEFAULT_IMAGE.height) });
  const alt = image ? record?.alt : DEFAULT_IMAGE.alt;
  if (alt) meta.push({ property: "og:image:alt", content: alt }, { name: "twitter:image:alt", content: alt });
  if (home) {
    meta.push({ "script:ld+json": { "@context": "https://schema.org", "@graph": [organization, { "@type": "WebSite", "@id": `${origin}/#website`, name: SITE_NAME, url: `${origin}/`, publisher: { "@id": organization["@id"] } }] } });
  } else if (record) {
    const media = record.youtube ? { video: { "@type": "VideoObject", name: record.title, description: summary, thumbnailUrl: picture || undefined, uploadDate: record.date || undefined, embedUrl: `https://www.youtube-nocookie.com/embed/${record.youtube}` } } : {};
    meta.push({ "script:ld+json": {
      "@context": "https://schema.org",
      "@type": record.type === "episode" ? "PodcastEpisode" : "Article",
      ...(record.type === "episode" ? { name: record.title } : { headline: clip(record.title, 110) }),
      description: summary,
      url,
      image: picture || undefined,
      datePublished: record.date || undefined,
      author: record.author ? { "@type": "Person", name: record.author } : undefined,
      publisher: organization,
      isAccessibleForFree: !record.premium,
      ...media,
    } });
  } else {
    meta.push({ "script:ld+json": { "@context": "https://schema.org", "@type": "WebPage", name: title, description: summary, url, isPartOf: { "@type": "WebSite", name: SITE_NAME, url: `${origin}/` } } });
  }
  return { meta, links: [{ rel: "canonical", href: url }] };
}
