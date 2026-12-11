import { createContext, useContext, type ReactNode } from 'react';
import type { ContentRecord } from '../data/catalog';
import type { PageView } from '../data/view';

const empty: PageView = { records: [], total: 0, termCounts: {}, articleHtml: '', origin: '' };
const ViewContext = createContext<PageView>(empty);
export function CatalogProvider({ view, children }: { view: PageView; children: ReactNode }) {
  return <ViewContext.Provider value={view}>{children}</ViewContext.Provider>;
}
/** The records this page was given: not the whole catalog. */
export function usePublicCatalog(): ContentRecord[] { return useContext(ViewContext).records; }
export function usePageView() { return useContext(ViewContext); }
