import handler from '@tanstack/react-start/server-entry';
// The existing CMS remains the authorization boundary for all editorial writes.
// @ts-expect-error The retained backend is JavaScript.
import studio from '../worker/index.js';
// @ts-expect-error The retained backend is JavaScript.
import { countHit, findRedirect } from '../worker/redirects.js';

type Redirect = { location?: string; code: number; from: string } | null;

export default {
  async fetch(request: Request, env: Cloudflare.Env, ctx: ExecutionContext) {
    const url = new URL(request.url);
    const path = url.pathname;
    if (/^\/(admin(?:\/|$)|api\/|media\/)/.test(path) || path === '/sitemap.xml' || path === '/assets/search.json' || path === '/assets/style.css') {
      return studio.fetch(request, env, ctx);
    }
    const response = await handler.fetch(request);
    const headers = new Headers(response.headers);
    // No shared caching of server-rendered content; drafts must never leak through caches.
    headers.set('Cache-Control', 'no-store');
    headers.set('X-Content-Type-Options', 'nosniff');

    // No page here: an old URL may have moved. Live pages always win over redirects.
    // The router's own "add a trailing slash" bounce counts as no page, so an old URL
    // reaches its destination in one permanent redirect instead of two.
    const location = response.headers.get('Location');
    const slashBounce = response.status >= 300 && response.status < 400 && !path.endsWith('/')
      && location !== null && new URL(location, url).pathname === `${path}/`;
    if ((response.status === 404 || slashBounce) && (request.method === 'GET' || request.method === 'HEAD')) {
      let redirect: Redirect = null;
      try {
        redirect = await findRedirect(env.DB, url);
      } catch (error) {
        console.error('redirect lookup failed', error);
      }
      if (redirect?.location) {
        await response.body?.cancel();
        countHit(env.DB, redirect.from, ctx);
        return new Response(null, {
          status: redirect.code,
          headers: {
            Location: redirect.location,
            'Cache-Control': redirect.code === 301 ? 'max-age=3600' : 'no-store',
            'X-Content-Type-Options': 'nosniff',
          },
        });
      }
      if (redirect?.code === 410) {
        countHit(env.DB, redirect.from, ctx);
        return new Response(response.body, { status: 410, statusText: 'Gone', headers });
      }
    }
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
  },
} satisfies ExportedHandler<Cloudflare.Env>;
