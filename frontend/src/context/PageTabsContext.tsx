import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';

/** One sub-page shown in the sidebar under its page, e.g. Leave → Approvals (3). */
export interface PageTab {
  id: string;
  label: string;
}

interface PageTabsValue {
  /** The open page and its sub-page from the address bar (#/leave/approvals). */
  page: string;
  sub: string | null;
  setSub: (sub: string) => void;
  /** What each page last reported: the sub-pages this user may use, and the one showing. */
  tabs: Record<string, PageTab[]>;
  current: Record<string, string>;
  report: (page: string, tabs: PageTab[], current: string) => void;
}

const PageTabsContext = createContext<PageTabsValue | null>(null);

// Sub-pages a page reported before, kept per role so the sidebar can show them (count, arrow) before the
// page is opened in this session. Counts in labels, e.g. "Candidates (3)", are dropped: they would be stale.
const CACHE = 'vetan.pageTabs.v1';
const readCache = (key: string): Record<string, PageTab[]> => {
  try {
    const all = JSON.parse(localStorage.getItem(CACHE) || '{}');
    return all && typeof all[key] === 'object' ? all[key] : {};
  } catch {
    return {};
  }
};
const writeCache = (key: string, page: string, list: PageTab[]) => {
  try {
    const all = JSON.parse(localStorage.getItem(CACHE) || '{}') || {};
    all[key] = { ...(all[key] || {}), [page]: list.map((t) => ({ id: t.id, label: t.label.replace(/\s*\(\d+\)$/, '') })) };
    localStorage.setItem(CACHE, JSON.stringify(all));
  } catch {
    /* storage unavailable: the sidebar learns the sub-pages when each page opens */
  }
};

export const PageTabsProvider: React.FC<{ page: string; sub: string | null; setSub: (sub: string) => void; cacheKey?: string; children: React.ReactNode }> = ({
  page, sub, setSub, cacheKey = '', children,
}) => {
  const [tabs, setTabs] = useState<Record<string, PageTab[]>>(() => readCache(cacheKey));
  const [current, setCurrent] = useState<Record<string, string>>({});
  // Another role (role switch or employee view): start from what that role saw before
  useEffect(() => { setTabs(readCache(cacheKey)); setCurrent({}); }, [cacheKey]);
  const report = useCallback((p: string, list: PageTab[], cur: string) => {
    setTabs((prev) => (JSON.stringify(prev[p]) === JSON.stringify(list) ? prev : { ...prev, [p]: list }));
    setCurrent((prev) => (prev[p] === cur ? prev : { ...prev, [p]: cur }));
    writeCache(cacheKey, p, list);
  }, [cacheKey]);
  const value = useMemo(() => ({ page, sub, setSub, tabs, current, report }), [page, sub, setSub, tabs, current, report]);
  return <PageTabsContext.Provider value={value}>{children}</PageTabsContext.Provider>;
};

/** The sidebar reads the sub-pages that pages have reported. */
export const usePageTabsState = () => useContext(PageTabsContext);

type Setter<T> = (next: T | ((prev: T) => T)) => void;

/**
 * A page's tabs, shown as sub-items in the sidebar instead of a tab bar on the page.
 * `tabs` are the ones this user may open; the open one comes from the address bar, or
 * `fallback` (else the first) when none or an unavailable one is asked for.
 */
export function usePageTabs<T extends string>(page: string, tabs: { id: T; label: string }[], fallback?: T): [T, Setter<T>] {
  const ctx = useContext(PageTabsContext);
  const [local, setLocal] = useState<string | null>(null); // outside the app shell (tests, embeds)
  const ids = tabs.map((t) => t.id);
  const asked = ctx ? (ctx.page === page ? ctx.sub : null) : local;
  const def = (fallback && ids.includes(fallback) ? fallback : ids[0]) as T;
  const active = (asked && ids.includes(asked as T) ? asked : def) as T;

  const key = JSON.stringify(tabs);
  useEffect(() => {
    if (ctx && ids.length) ctx.report(page, tabs.map(({ id, label }) => ({ id, label })), active);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ctx?.report, page, key, active]);

  const set: Setter<T> = useCallback((next) => {
    const value = typeof next === 'function' ? (next as (p: T) => T)(active) : next;
    if (value === active) return;
    if (ctx) ctx.setSub(value);
    else setLocal(value);
  }, [ctx, active]);

  return [active, set];
}
