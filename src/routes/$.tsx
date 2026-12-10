import { createFileRoute, notFound, redirect, useLocation } from '@tanstack/react-router';
import { SiteShell } from '../components/SiteShell';
import { ContentPage, getPageMeta } from '../pages/ContentPage';
import { loadPublishedPage } from '../data/published';
import { CatalogProvider } from '../components/CatalogProvider';
import { normalizePath } from '../data/catalog';
import { aliases } from '../data/view';
import { seoHead } from '../data/seo';

export const Route = createFileRoute('/$')({
  staleTime: 0, preloadStaleTime: 0,
  loader: async ({ location }) => {
    // Old WordPress duplicates (such as /about-2/) send visitors and search engines to the real page.
    const alias = aliases[normalizePath(location.pathname)];
    if (alias) throw redirect({ to: '/$/', params: { _splat: alias.replace(/^\/|\/$/g, '') }, statusCode: 301 });
    const view = await loadPublishedPage({ data: location.pathname });
    const meta = getPageMeta(location.pathname, view);
    if (!meta.found) throw notFound();
    return { view, meta: { title: meta.title, description: meta.description, image: meta.image, record: meta.record } };
  },
  head: ({ loaderData, match }) => loaderData
    ? seoHead({ origin: loaderData.view.origin, path: normalizePath(match.pathname), ...loaderData.meta })
    : { meta: [{ title: 'Page not found · Anabaptist Perspectives' }] },
  component: Page,
});

function Page() {
  const pathname = useLocation({ select: (location) => location.pathname });
  const { view } = Route.useLoaderData();
  return <CatalogProvider view={view}><SiteShell><ContentPage key={pathname} pathname={pathname} articleHtml={view.articleHtml} /></SiteShell></CatalogProvider>;
}
