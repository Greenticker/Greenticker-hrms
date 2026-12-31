import { useCallback, useState } from 'react';

/**
 * useState that survives a page refresh: the value is kept in this browser tab's session storage.
 * Used for the tabs and views inside a page, so a refresh comes back to the same tab (the page
 * itself is in the address bar, and useScrollRestore brings back the scroll position).
 * Values are cleared when a different person or role signs in (see claimStickyState).
 */
const PREFIX = 'vetan.state.v1:';
const OWNER = 'vetan.state.owner';

export function useStickyState<T>(key: string, initial: T | (() => T)): [T, (next: T | ((prev: T) => T)) => void] {
  const [value, setValue] = useState<T>(() => {
    try {
      const raw = sessionStorage.getItem(PREFIX + key);
      if (raw !== null) return JSON.parse(raw) as T;
    } catch { /* storage blocked or bad value: use the default */ }
    return typeof initial === 'function' ? (initial as () => T)() : initial;
  });
  const set = useCallback((next: T | ((prev: T) => T)) => {
    setValue((prev) => {
      const v = typeof next === 'function' ? (next as (p: T) => T)(prev) : next;
      try { sessionStorage.setItem(PREFIX + key, JSON.stringify(v)); } catch { /* nothing to remember */ }
      return v;
    });
  }, [key]);
  return [value, set];
}

/** Forget every remembered tab when someone else (or another role / view) is now signed in. */
export function claimStickyState(owner: string | null) {
  try {
    if (owner && sessionStorage.getItem(OWNER) === owner) return;
    for (let i = sessionStorage.length - 1; i >= 0; i -= 1) {
      const k = sessionStorage.key(i);
      if (k && k.startsWith(PREFIX)) sessionStorage.removeItem(k);
    }
    if (owner) sessionStorage.setItem(OWNER, owner);
    else sessionStorage.removeItem(OWNER);
  } catch { /* storage blocked */ }
}
