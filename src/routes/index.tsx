import { createFileRoute } from '@tanstack/react-router';
import { HomePage } from '../components/HomePage';
import { SiteShell } from '../components/SiteShell';
import { CatalogProvider } from '../components/CatalogProvider';
import { loadPublishedPage } from '../data/published';
import { homeCopy } from '../data/home';
import { seoHead } from '../data/seo';

export const Route = createFileRoute('/')({
  staleTime: 0, preloadStaleTime: 0,
  loader: () => loadPublishedPage({ data: '/' }),
  head: ({ loaderData }) => loaderData ? seoHead({
    origin: loaderData.origin, path: '/', home: true,
    title: homeCopy.heroLines.join(' '),
    description: 'Using digital media to encourage allegiance to Jesus’ sacrificial kingdom. Weekly interviews in audio and video, narrated essays, and Anabaptist Origins.',
    image: loaderData.records.find(record => record.type === 'episode')?.image,
  }) : {},
  component: Home,
});
function Home() {
  const view = Route.useLoaderData();
  return <CatalogProvider view={view}><SiteShell><HomePage /></SiteShell></CatalogProvider>;
}
