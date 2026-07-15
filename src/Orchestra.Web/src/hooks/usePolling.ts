import { useEffect, useRef } from 'react';

/**
 * Runs `fn` immediately, then repeatedly every `intervalMs` — but only while the
 * browser tab is visible. When the tab is hidden (backgrounded, minimized, or on
 * another tab) the timer is cleared so no requests are made; when it becomes
 * visible again `fn` runs once immediately and the interval resumes.
 *
 * This is the main lever keeping Azure SQL cost down: an idle/background tab used
 * to poll every 5s, which kept the API warm and hit the DB continuously. Pausing
 * while hidden removes that pointless background load. `deps` behaves like a
 * useEffect dependency list — changing it re-runs `fn` immediately and restarts
 * the interval (e.g. when a filter changes).
 */
export function usePolling(fn: () => void, intervalMs: number, deps: unknown[] = []) {
  const fnRef = useRef(fn);
  fnRef.current = fn;

  useEffect(() => {
    let timer: ReturnType<typeof setInterval> | undefined;

    const start = () => {
      if (timer === undefined) timer = setInterval(() => fnRef.current(), intervalMs);
    };
    const stop = () => {
      if (timer !== undefined) {
        clearInterval(timer);
        timer = undefined;
      }
    };

    const onVisibility = () => {
      if (document.hidden) {
        stop();
      } else {
        fnRef.current(); // catch up on anything missed while hidden
        start();
      }
    };

    fnRef.current();
    if (!document.hidden) start();
    document.addEventListener('visibilitychange', onVisibility);

    return () => {
      stop();
      document.removeEventListener('visibilitychange', onVisibility);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [intervalMs, ...deps]);
}
