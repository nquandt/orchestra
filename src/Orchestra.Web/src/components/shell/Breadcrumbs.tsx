import { Link, useLocation } from '@tanstack/react-router';
import { ChevronRight } from 'lucide-react';
import { SECTION_LABEL } from './nav';

/**
 * Breadcrumbs, so "up" exists as a concept distinct from "back".
 *
 * Detail pages used to offer only a "← Back" button wired to
 * `window.history.back()`. That is not "up": arriving at a session from a link in
 * the events feed and pressing Back returns you to the events feed, not to the
 * session list the page belongs under. Both are useful, and they are not the same
 * affordance — this is the missing one.
 *
 * Long ids are truncated for display only; the crumb still carries the full id in
 * its title so it can be read and copied.
 */
export function Breadcrumbs() {
  const { pathname } = useLocation();
  const segments = pathname.split('/').filter(Boolean);
  if (segments.length === 0) return null;

  const [section, ...rest] = segments;
  const sectionLabel = SECTION_LABEL[section];
  const rootClass =
    rest.length === 0
      ? 'font-medium text-foreground'
      : 'text-muted-foreground transition-colors hover:text-foreground';

  return (
    <nav aria-label="Breadcrumb" className="flex min-w-0 items-center gap-1 text-sm">
      {/* Only a known section is a link. An unrecognised first segment is shown as
          text rather than cast into the router's typed route union — a crumb that
          navigates nowhere useful is worse than one that does not navigate. */}
      {sectionLabel ? (
        <Link to={`/${section}` as '/sessions'} className={rootClass}>
          {sectionLabel}
        </Link>
      ) : (
        <span className={rootClass}>{section}</span>
      )}
      {rest.map((seg, i) => {
        const last = i === rest.length - 1;
        const label = seg === 'new' ? 'New' : seg.length > 12 ? `${seg.slice(0, 12)}…` : seg;
        return (
          <span key={seg} className="flex min-w-0 items-center gap-1">
            <ChevronRight className="size-3.5 shrink-0 text-muted-foreground/50" />
            <span
              title={seg}
              className={
                last
                  ? 'truncate font-medium text-foreground'
                  : 'truncate text-muted-foreground'
              }
            >
              {label}
            </span>
          </span>
        );
      })}
    </nav>
  );
}
