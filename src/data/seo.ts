import type { ContentRecord } from "./catalog";

export const SITE_NAME = "Anabaptist Perspectives";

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
  const fullTitle = home ? `${SITE_NAME}: ${title}` : `${title} · ${SITE_NAME}`;
  const summary = clip(description);
  const social = clip(description, 300);
  const picture = image ? absolute(origin, image) : "";
  const organization = { "@type": "Organization", "@id": `${origin}/#organization`, name: SITE_NAME, url: `${origin}/`, logo: `${origin}/assets/logo.svg` };
  const meta: Array<Record<string, unknown>> = [
    { title: fullTitle },
    { name: "description", content: summary },
    { property: "og:site_name", content: SITE_NAME },
    { property: "og:type", content: record ? "article" : "website" },
    { property: "og:title", content: home ? SITE_NAME : title },
    { property: "og:description", content: social },
    { property: "og:url", content: url },
    { name: "twitter:card", content: picture ? "summary_large_image" : "summary" },
    { name: "twitter:title", content: home ? SITE_NAME : title },
    { name: "twitter:description", content: social },
  ];
  if (picture) meta.push({ property: "og:image", content: picture }, { name: "twitter:image", content: picture });
  if (record?.alt && picture) meta.push({ property: "og:image:alt", content: record.alt });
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
