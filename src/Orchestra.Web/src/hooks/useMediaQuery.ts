import { useSyncExternalStore } from 'react';

/**
 * Subscribe to a CSS media query from JS.
 *
 * Used where a decision genuinely cannot be expressed in CSS — the sidebar shows
 * a tooltip only while it is collapsed to an icon rail, and a tooltip's existence
 * is a React-tree question, not a style one. Prefer a Tailwind breakpoint utility
 * everywhere it *can* be expressed in CSS; this is the exception, not the tool.
 */
export function useMediaQuery(query: string): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const mql = window.matchMedia(query);
      mql.addEventListener('change', onChange);
      return () => mql.removeEventListener('change', onChange);
    },
    () => window.matchMedia(query).matches,
    () => false, // SSR/prerender: assume the wide layout.
  );
}

/** Tailwind's `lg` breakpoint. Keep in step with the sidebar's `lg:` utilities. */
export const LG_QUERY = '(min-width: 64rem)';
