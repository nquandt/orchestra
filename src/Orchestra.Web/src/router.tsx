import { createRootRoute, createRoute, createRouter, lazyRouteComponent, redirect } from '@tanstack/react-router';
import Root from './App';
import { LoadingState } from './components/ui';
import { NotFoundPage, RouteErrorPage } from './pages/RouteStatus';

/**
 * The route tree.
 *
 * Migrated off the deprecated class API (`new RootRoute()`, `new Route()`) to
 * `createRootRoute`/`createRoute`. The classes still worked but are on their way
 * out, and the functional API is what every current TanStack Router document
 * describes — the mismatch was a standing tax on anyone reading the docs while
 * editing this file.
 *
 * Every page component is loaded with `lazyRouteComponent`, which is WQ-07's
 * answer. The bundle was already past Vite's 500 kB warning with no splitting,
 * and this redesign adds Tailwind, Radix and assistant-ui on top. Splitting had
 * to arrive *with* the libraries rather than after them: the heaviest page by far
 * is the session view (assistant-ui plus the markdown stack), and it is the one
 * page a user reaches by deep link rather than by browsing.
 *
 * `defaultPreload: 'intent'` means hovering a link fetches its chunk, so the
 * split is invisible in normal navigation.
 */
const rootRoute = createRootRoute({
  component: Root,
  notFoundComponent: NotFoundPage,
  errorComponent: RouteErrorPage,
});

const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/',
  // A redirect in `beforeLoad`, not a `navigate()` in a render body. The old
  // version navigated while rendering, which is a side effect during render.
  beforeLoad: () => {
    throw redirect({ to: '/sessions' });
  },
});

// --- Work ------------------------------------------------------------------

const sessionsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/sessions',
  component: lazyRouteComponent(() => import('./pages/SessionsPage'), 'SessionsPage'),
});

// Declared before `/sessions/$sessionId` so the literal segment is not captured
// as an id. TanStack Router ranks static segments above dynamic ones regardless,
// but relying on that silently is how a `/sessions/new` route becomes a session
// detail page for a session called "new".
const newSessionRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/sessions/new',
  component: lazyRouteComponent(() => import('./pages/NewSessionPage'), 'NewSessionPage'),
});

const sessionDetailRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/sessions/$sessionId',
  component: lazyRouteComponent(() => import('./pages/SessionView'), 'SessionViewRoute'),
});

const jobsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/jobs',
  component: lazyRouteComponent(() => import('./pages/Dashboard'), 'Dashboard'),
});

const jobDetailRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/jobs/$jobId',
  component: lazyRouteComponent(() => import('./pages/JobView'), 'JobViewRoute'),
});

const tasksRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/tasks',
  // Declared so `?task=<id>` survives navigation. `TaskBoard` reads it off
  // `window.location.search` rather than through the router, and an undeclared
  // search param is not guaranteed to be carried — the deep link from a job to
  // its task goes through here.
  validateSearch: (search: Record<string, unknown>) => ({
    task: typeof search.task === 'string' ? search.task : undefined,
  }),
  component: lazyRouteComponent(() => import('./pages/TaskBoard'), 'TaskBoard'),
});

// --- Catalog ---------------------------------------------------------------

const projectsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/projects',
  component: lazyRouteComponent(() => import('./pages/ProjectsPage'), 'ProjectsPage'),
});

const reposRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/repos',
  component: lazyRouteComponent(() => import('./pages/ReposPage'), 'ReposPage'),
});

// --- Activity --------------------------------------------------------------

const eventsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/events',
  component: lazyRouteComponent(() => import('./pages/EventsFeed'), 'EventsFeed'),
});

// --- Organisation: homes for the surfaces phase 8 still owes (WQ-04) --------

const teamsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/teams',
  component: lazyRouteComponent(() => import('./pages/PlannedPage'), 'TeamsPage'),
});

const auditRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/audit',
  component: lazyRouteComponent(() => import('./pages/PlannedPage'), 'AuditPage'),
});

const agentsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/agents',
  component: lazyRouteComponent(() => import('./pages/PlannedPage'), 'AgentsPage'),
});

const settingsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/settings',
  component: lazyRouteComponent(() => import('./pages/SettingsPage'), 'SettingsPage'),
});

const routeTree = rootRoute.addChildren([
  indexRoute,
  settingsRoute,
  sessionsRoute,
  newSessionRoute,
  sessionDetailRoute,
  jobsRoute,
  jobDetailRoute,
  tasksRoute,
  projectsRoute,
  reposRoute,
  eventsRoute,
  teamsRoute,
  auditRoute,
  agentsRoute,
]);

export const router = createRouter({
  routeTree,
  defaultPreload: 'intent',
  defaultPendingComponent: () => <LoadingState />,
});

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router;
  }
}
