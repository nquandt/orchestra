import { RootRoute, Route, createRouter } from '@tanstack/react-router'
import Root from './App'
import { Dashboard } from './pages/Dashboard'
import { TaskBoard } from './pages/TaskBoard'
import { EventsFeed } from './pages/EventsFeed'
import { JobView } from './pages/JobView'
import { ProjectsPage } from './pages/ProjectsPage'
import { ReposPage } from './pages/ReposPage'
import { SessionsPage } from './pages/SessionsPage'
import { SessionView } from './pages/SessionView'
import { NewSessionPage } from './pages/NewSessionPage'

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

// Sessions routes (interactive remote sessions — not jobs)
const sessionsRoute = new Route({
  getParentRoute: () => rootRoute,
  path: '/sessions',
  component: SessionsPage,
})

const newSessionRoute = new Route({
  getParentRoute: () => rootRoute,
  path: '/sessions/new',
  component: NewSessionPage,
})

const sessionDetailRoute = new Route({
  getParentRoute: () => rootRoute,
  path: '/sessions/$sessionId',
  component: SessionDetailView,
})

function SessionDetailView() {
  const params = sessionDetailRoute.useParams()
  return <SessionView sessionId={params.sessionId} onBack={() => window.history.back()} />
}

// Tasks route
const tasksRoute = new Route({
  getParentRoute: () => rootRoute,
  path: '/tasks',
  component: TaskBoard,
})

// Events route
const eventsRoute = new Route({
  getParentRoute: () => rootRoute,
  path: '/events',
  component: EventsFeed,
})

// Projects route
const projectsRoute = new Route({
  getParentRoute: () => rootRoute,
  path: '/projects',
  component: ProjectsPage,
})

// Repos route
const reposRoute = new Route({
  getParentRoute: () => rootRoute,
  path: '/repos',
  component: ReposPage,
})

// Create route tree
const routeTree = rootRoute.addChildren([
  jobsRoute,
  jobDetailRoute,
  sessionsRoute,
  newSessionRoute,
  sessionDetailRoute,
  tasksRoute,
  eventsRoute,
  projectsRoute,
  reposRoute,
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
