import { useEffect } from 'react';

const KEY = 'vetan.scroll.v1';
const GIVE_UP_MS = 6000;

/**
 * Keeps the page where it was across a refresh. The scroll position is saved for the current page
 * (its #/ address) as the user scrolls, and on load we scroll back to it. Pages fetch their data after
 * they mount, so the position may not exist yet: we keep trying until the page is tall enough, the user
 * scrolls or clicks themselves, or a few seconds pass.
 */
export function useScrollRestore() {
  useEffect(() => {
    if ('scrollRestoration' in history) history.scrollRestoration = 'manual';

    const save = () => {
      try {
        sessionStorage.setItem(KEY, JSON.stringify({ hash: window.location.hash || '', y: Math.round(window.scrollY) }));
      } catch { /* storage blocked: nothing to remember */ }
    };

    let saved: { hash: string; y: number } | null = null;
    try { saved = JSON.parse(sessionStorage.getItem(KEY) || 'null'); } catch { saved = null; }

    let timer: number | undefined;
    let stopped = false;
    const stop = () => {
      stopped = true;
      if (timer) window.clearInterval(timer);
      ['wheel', 'touchstart', 'keydown', 'mousedown'].forEach((e) => window.removeEventListener(e, stop));
    };

    if (saved && saved.y > 0 && saved.hash === (window.location.hash || '')) {
      const target = saved.y;
      const started = Date.now();
      const attempt = () => {
        if (stopped) return;
        const reachable = document.documentElement.scrollHeight - window.innerHeight;
        window.scrollTo(0, Math.min(target, Math.max(0, reachable)));
        if (reachable >= target || Date.now() - started > GIVE_UP_MS) stop();
      };
      // The user taking over cancels the restore
      ['wheel', 'touchstart', 'keydown', 'mousedown'].forEach((e) => window.addEventListener(e, stop, { passive: true }));
      attempt();
      timer = window.setInterval(attempt, 100);
    }

    let pending = 0;
    const onScroll = () => {
      // While restoring, our own scrolls must not overwrite the saved spot
      if (!stopped && timer) return;
      if (pending) return;
      pending = window.requestAnimationFrame(() => { pending = 0; save(); });
    };
    const onLeave = () => { if (stopped || !timer) save(); };
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('pagehide', onLeave);
    return () => {
      stop();
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('pagehide', onLeave);
      if (pending) window.cancelAnimationFrame(pending);
    };
  }, []);
}
