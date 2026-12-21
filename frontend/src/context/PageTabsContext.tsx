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

export const PageTabsProvider: React.FC<{ page: string; sub: string | null; setSub: (sub: string) => void; children: React.ReactNode }> = ({
  page, sub, setSub, children,
}) => {
  const [tabs, setTabs] = useState<Record<string, PageTab[]>>({});
  const [current, setCurrent] = useState<Record<string, string>>({});
  const report = useCallback((p: string, list: PageTab[], cur: string) => {
    setTabs((prev) => (JSON.stringify(prev[p]) === JSON.stringify(list) ? prev : { ...prev, [p]: list }));
    setCurrent((prev) => (prev[p] === cur ? prev : { ...prev, [p]: cur }));
  }, []);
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
