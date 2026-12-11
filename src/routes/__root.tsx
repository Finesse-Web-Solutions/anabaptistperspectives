import { createRootRoute, HeadContent, Outlet, Scripts, Link } from '@tanstack/react-router';
import type { ReactNode } from 'react';
import stylesUrl from '../styles.css?url';
import poppinsRegular from '@fontsource/poppins/files/poppins-latin-400-normal.woff2?url';
import poppinsBold from '@fontsource/poppins/files/poppins-latin-700-normal.woff2?url';

export const Route = createRootRoute({
  head: () => ({
    meta: [
      { charSet: 'utf-8' },
      { name: 'viewport', content: 'width=device-width, initial-scale=1' },
      { title: 'Anabaptist Perspectives' },
      { name: 'description', content: 'Using digital media to encourage allegiance to Jesus’ sacrificial kingdom. Weekly interviews in audio and video, narrated essays, and Anabaptist Origins.' },
      { name: 'robots', content: 'noindex, nofollow' },
    ],
    links: [
      { rel: 'stylesheet', href: stylesUrl },
      { rel: 'icon', type: 'image/svg+xml', href: '/assets/brand-mark.svg' },
      // Body text and headings on every page; preloading them lets the brand font arrive before first paint.
      { rel: 'preload', href: poppinsRegular, as: 'font', type: 'font/woff2', crossOrigin: 'anonymous' },
      { rel: 'preload', href: poppinsBold, as: 'font', type: 'font/woff2', crossOrigin: 'anonymous' },
    ],
  }),
  component: () => <Document><Outlet /></Document>,
  errorComponent: () => <main className="mx-auto max-w-3xl px-6 py-24"><h1 className="text-4xl">Content is temporarily unavailable.</h1><p className="mt-4">Please try again shortly. Your saved content has not been changed.</p><a className="mt-6 inline-block text-brand underline" href="/">Try the homepage again</a></main>,
  notFoundComponent: () => <main className="mx-auto max-w-3xl px-6 py-24"><h1 className="text-4xl">This page could not be found.</h1><Link className="mt-6 inline-block text-brand underline" to="/">Return to the homepage</Link></main>,
});

function Document({ children }: { children: ReactNode }) {
  return <html lang="en"><head><HeadContent /></head><body>{children}<Scripts /></body></html>;
}
