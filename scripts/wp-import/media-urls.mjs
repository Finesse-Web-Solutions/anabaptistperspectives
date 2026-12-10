// Which URLs are old-site media files. Shared by fetch-media.mjs (what to download) and
// transform.mjs (what to rewrite to /media/<id>), so the two always agree.
export const FILE_URL = /https?:\/\/(?:media\.anabaptistperspectives\.org|(?:www\.)?anabaptistperspectives\.org\/wp-content\/uploads|(?:www\.)?anabaptistorigins\.org\/wp-content\/uploads)\/[^\s"'<>()\\]+?\.(?:jpe?g|png|gif|webp|avif|svg|pdf|mp3|m4a|mp4|docx?|pptx?|xlsx?)(?=[\s"'<>()\\?#,]|$)/gi;

// Donation imports and subscriber lists live in the media library as CSV. Never copied.
export const isExcluded = (url) => /\.csv(?:$|[?#])/i.test(url);
