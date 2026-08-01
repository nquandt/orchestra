import { Link, Outlet, useLocation } from '@tanstack/react-router';
import { version } from '../../../package.json';
import { Badge, Tooltip } from '../ui';
import { cn } from '../../lib/cn';
import { LG_QUERY, useMediaQuery } from '../../hooks/useMediaQuery';
import { NAV } from './nav';
import { Breadcrumbs } from './Breadcrumbs';
import { UserMenu } from './UserMenu';

/**
 * The application shell: a sidebar and a header that are present on **every**
 * route, detail pages included.
 *
 * The tab strip this replaces was hidden on detail routes by a regex
 * (`!/^\/(jobs|sessions)\/./`), which removed all navigation from the session
 * page — the surface users spend the most time on. There was no way up, no sense
 * of place, and no route indicator; the only affordance was a Back button wired
 * to `window.history.back()`.
 *
 * Layout note: the shell owns the viewport height (`h-dvh`) and `<main>` is the
 * only scroll container. That is what lets the session view be `h-full` with an
 * internally scrolling transcript, instead of the `calc(100dvh - 5.5rem)` magic
 * number it used to carry — a number that silently became wrong the moment the
 * header's height changed.
 */
export function AppShell() {
  return (
    <div className="flex h-dvh overflow-hidden bg-background">
      <Sidebar />
      <div className="flex min-w-0 flex-1 flex-col">
        <Header />
        <main className="min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto h-full max-w-[1800px] px-4 py-4 lg:px-6">
            <Outlet />
          </div>
        </main>
      </div>
    </div>
  );
}

function Sidebar() {
  const { pathname } = useLocation();
  const section = `/${pathname.split('/')[1] ?? ''}`;
  // Only label the rail when the label is not already on screen; a tooltip that
  // repeats visible text is noise.
  const expanded = useMediaQuery(LG_QUERY);

  return (
    // Collapses to an icon rail below `lg` rather than switching to a second
    // mobile layout — one DOM tree, so there is only one thing to keep correct.
    <aside className="flex w-14 shrink-0 flex-col gap-1 overflow-y-auto border-r border-border bg-card/40 py-3 lg:w-56">
      <Link
        to="/sessions"
        className="mb-3 flex items-center gap-2 px-3 lg:px-4"
        aria-label="Orchestra home"
      >
        <span className="text-xl leading-none">🎵</span>
        <span className="hidden text-base font-semibold tracking-tight lg:inline">Orchestra</span>
      </Link>

      {NAV.map((group) => (
        <div key={group.label} className="mb-1">
          <div className="mb-1 hidden px-4 text-[0.65rem] font-medium uppercase tracking-wider text-muted-foreground/70 lg:block">
            {group.label}
          </div>
          {/* The rail has no room for a group heading, so it gets a rule instead —
              the grouping is still legible without the words. */}
          <div className="mx-3 mb-1 h-px bg-border lg:hidden" />
          <ul className="flex flex-col gap-0.5 px-2">
            {group.items.map((item) => {
              const active = section === item.to;
              const Icon = item.icon;
              return (
                <li key={item.to}>
                  <Tooltip content={expanded ? null : item.label} side="right">
                    <Link
                      to={item.to}
                      className={cn(
                        'flex items-center gap-2.5 rounded-md px-2.5 py-1.5 text-sm transition-colors',
                        'justify-center lg:justify-start',
                        active
                          ? 'bg-accent font-medium text-accent-foreground'
                          : 'text-muted-foreground hover:bg-accent/50 hover:text-foreground',
                      )}
                      aria-current={active ? 'page' : undefined}
                    >
                      <Icon className="size-4 shrink-0" />
                      <span className="hidden truncate lg:inline">{item.label}</span>
                      {item.planned && (
                        <Badge
                          variant="outline"
                          className="ml-auto hidden text-[0.6rem] lg:inline-flex"
                        >
                          soon
                        </Badge>
                      )}
                    </Link>
                  </Tooltip>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </aside>
  );
}

function Header() {
  const isDockerBuild = __DOCKER_IMAGE_ID__ !== 'unknown';
  const buildSource = isDockerBuild ? __DOCKER_IMAGE_ID__ : __GIT_COMMIT_HASH__;
  const buildLabel = isDockerBuild ? 'docker' : 'git';

  return (
    <header className="flex h-12 shrink-0 items-center gap-3 border-b border-border px-4 lg:px-6">
      <Breadcrumbs />
      <div className="ml-auto flex items-center gap-2">
        <Tooltip
          side="bottom"
          content={
            <div className="space-y-0.5 font-mono">
              <div>Version: {version}</div>
              <div>
                {buildLabel}: {buildSource}
              </div>
              {__GIT_COMMIT_DATE__ !== 'unknown' && <div>Date: {__GIT_COMMIT_DATE__}</div>}
              {__APP_BUILD_TIME__ !== 'unknown' && (
                <div>Built: {new Date(__APP_BUILD_TIME__).toLocaleString()}</div>
              )}
            </div>
          }
        >
          <span className="hidden cursor-help font-mono text-xs text-muted-foreground/70 md:inline">
            v{version} ({buildLabel}: {buildSource.slice(0, 12)})
          </span>
        </Tooltip>
        <UserMenu />
      </div>
    </header>
  );
}
