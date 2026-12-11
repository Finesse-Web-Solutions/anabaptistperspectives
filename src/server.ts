import handler from '@tanstack/react-start/server-entry';
// The existing CMS remains the authorization boundary for all editorial writes.
// @ts-expect-error The retained backend is JavaScript.
import studio from '../worker/index.js';

/** Sent on every response, Studio included. */
const BASE_HEADERS: Record<string, string> = {
  'Strict-Transport-Security': 'max-age=31536000',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'SAMEORIGIN',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
};

/**
 * Public pages only. Inline scripts stay allowed because the framework writes its page data
 * inline; images and audio come from several hosts (old media library, Origins, map tiles).
 */
const PUBLIC_CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' data: https://fonts.gstatic.com",
  "img-src 'self' data: blob: https:",
  "media-src 'self' https:",
  "frame-src https://www.youtube-nocookie.com https://www.youtube.com https://player.captivate.fm",
  "connect-src 'self'",
  "form-action 'self' https:",
  "frame-ancestors 'self'",
  "base-uri 'self'",
  "object-src 'none'",
  'upgrade-insecure-requests',
].join('; ');

/**
 * Published pages are cached at the Cloudflare edge for a minute, so a publish shows up
 * within about 60 seconds. Browsers always revalidate. Drafts are never rendered here.
 */
const EDGE_TTL = 60;
const isLocal = (url: URL) => ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);

function withHeaders(response: Response, extra: Record<string, string>) {
  const headers = new Headers(response.headers);
  for (const [name, value] of Object.entries({ ...BASE_HEADERS, ...extra })) headers.set(name, value);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

export default {
  async fetch(request: Request, env: Cloudflare.Env, ctx: ExecutionContext) {
    const url = new URL(request.url);
    const path = url.pathname;
    if (/^\/(admin(?:\/|$)|api\/|media\/)/.test(path) || path === '/sitemap.xml' || path === '/assets/search.json' || path === '/assets/style.css') {
      return withHeaders(await studio.fetch(request, env, ctx), {});
    }

    const cacheable = request.method === 'GET' && !isLocal(url) && !request.headers.has('Authorization');
    const cacheKey = new Request(url.toString(), { method: 'GET' });
    const cache = (caches as unknown as { default: Cache }).default;
    if (cacheable) {
      const hit = await cache.match(cacheKey);
      if (hit) return withHeaders(hit, { 'Cache-Control': 'public, max-age=0, must-revalidate', 'X-Edge-Cache': 'HIT' });
    }

    const response = await handler.fetch(request);
    const isHtml = (response.headers.get('Content-Type') || '').includes('text/html');
    // HTML pages may be cached briefly (see EDGE_TTL); page data and other responses are not.
    const page = withHeaders(response, isHtml
      ? { 'Cache-Control': 'public, max-age=0, must-revalidate', 'Content-Security-Policy': PUBLIC_CSP }
      : { 'Cache-Control': 'no-store' });
    if (cacheable && isHtml && response.status === 200 && !response.headers.has('Set-Cookie')) {
      const stored = page.clone();
      const headers = new Headers(stored.headers);
      headers.set('Cache-Control', `public, max-age=${EDGE_TTL}`);
      ctx.waitUntil(cache.put(cacheKey, new Response(stored.body, { status: 200, headers })));
      page.headers.set('X-Edge-Cache', 'MISS');
    }
    return page;
  },
} satisfies ExportedHandler<Cloudflare.Env>;
