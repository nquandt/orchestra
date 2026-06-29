import { RootRoute, Route, createRouter } from '@tanstack/react-router'
import Root from './App'
import { Dashboard } from './pages/Dashboard'
import { TaskBoard } from './pages/TaskBoard'
import { EventsFeed } from './pages/EventsFeed'
import { JobView } from './pages/JobView'

// Root route
const rootRoute = new RootRoute({
  component: Root,
})

// Jobs route (dashboard)
const jobsRoute = new Route({
  getParentRoute: () => rootRoute,
  path: '/jobs',
  component: Dashboard,
})

// Job detail route
const jobDetailRoute = new Route({
  getParentRoute: () => rootRoute,
  path: '/jobs/$jobId',
  component: JobDetailView,
})

function JobDetailView() {
  const params = jobDetailRoute.useParams()
  return <JobView jobId={params.jobId} onBack={() => window.history.back()} />
}

// Tasks route
const tasksRoute = new Route({
  getParentRoute: () => rootRoute,
  path: '/tasks',
  component: TaskBoard,
  validateSearch: (search: Record<string, unknown>) => ({
    task: (search.task as string) || undefined,
  }),
})

// Events route
const eventsRoute = new Route({
  getParentRoute: () => rootRoute,
  path: '/events',
  component: EventsFeed,
})

// Create route tree
const routeTree = rootRoute.addChildren([
  jobsRoute,
  jobDetailRoute,
  tasksRoute,
  eventsRoute,
])

// Create router
export const router = createRouter({ 
  routeTree,
  defaultPreload: 'intent',
})

// Register router for type safety
declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router
  }
}
