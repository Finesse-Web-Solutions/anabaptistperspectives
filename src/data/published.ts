import { createServerFn } from '@tanstack/react-start';
import { getRequest } from '@tanstack/react-start/server';
import type { ContentRecord } from './catalog';
import { archiveBase, inArchive, isArchive, selectView, type PageView } from './view';

function validPath(pathname: unknown) {
  if (typeof pathname !== 'string' || pathname.length > 512 || !pathname.startsWith('/') || pathname.startsWith('//')) throw new Error('Invalid page path');
  return pathname;
}

async function publishedRecords(pathname: string): Promise<{ records: ContentRecord[]; articleHtml: string }> {
  const { env } = await import('cloudflare:workers');
  // @ts-expect-error Retained JavaScript backend, only public DTOs cross this boundary.
  const { getPublishedPage } = await import('../../worker/index.js');
  return getPublishedPage(env, pathname);
}

/** Only the records the requested page shows (see selectView). */
export const loadPublishedPage = createServerFn({ method: 'GET' })
  .validator(validPath)
  .handler(async ({ data }): Promise<PageView> => {
    const { records, articleHtml } = await publishedRecords(data);
    return selectView(records, data, articleHtml, new URL(getRequest().url).origin);
  });

/** Every record in one archive, fetched only when a visitor searches or filters it. */
export const loadArchiveIndex = createServerFn({ method: 'GET' })
  .validator((base: unknown) => {
    const path = validPath(base);
    if (!isArchive(archiveBase(path))) throw new Error('Not an archive');
    return archiveBase(path);
  })
  .handler(async ({ data }): Promise<ContentRecord[]> => {
    const { records } = await publishedRecords(data);
    return records.filter(record => inArchive(record, data)).map(record => ({ ...record, youtube: '', audio: '', video: '', file: '' }));
  });
