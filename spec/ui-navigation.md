# Web UI Navigation & Routing Architecture

## Overview

The Orchestra Web UI uses **TanStack Router** for client-side routing, enabling URL-based navigation across all pages. Each tab corresponds to a unique URL, allowing users to bookmark, share, and navigate using browser history.

## Vision

- **Shareable URLs** — Users can share direct links to specific views (e.g., `/jobs/abc123`)
- **Bookmarkable Tabs** — Each view has a permanent URL for quick access
- **Browser History** — Back/forward buttons work naturally (no manual state management)
- **Deep Linking** — Users can load the app at any route
- **Type-Safe** — Route parameters are validated at compile time via TypeScript
- **Version Visibility** — App version is always displayed for support and debugging

## Route Structure

### Primary Routes

| Path | Component | Purpose | Nav Tab |
|------|-----------|---------|---------|
| `/jobs` | Dashboard | List all jobs with creation form | Jobs |
| `/jobs/:jobId` | JobView | Detailed job status, conversation, logs | — (detail view) |
| `/tasks` | TaskBoard | Kanban board of tasks across statuses | Tasks |
| `/events` | EventsFeed | Real-time event stream from all jobs | Events |

### Default Behavior

- Root path `/` redirects to `/jobs`
- Pressing browser back from `/jobs/:jobId` returns to `/jobs`

### Route Parameters

**Job ID Parameter** — Used for accessing job details:

```typescript
// Route definition
path: '/jobs/$jobId'

// Navigation
navigate({ to: '/jobs/$jobId', params: { jobId: 'abc-123' } })

// Access in component
const { jobId } = jobDetailRoute.useParams()
```

The `$jobId` syntax indicates a dynamic segment that becomes a required parameter.

## Version Display

### Implementation

The version display combines multiple build identifiers to provide full traceability:

```typescript
// src/App.tsx
import { version } from '../package.json'

// At build time, these globals are injected by Vite
// - __GIT_COMMIT_HASH__: short commit hash (e.g., "abc1234")
// - __DOCKER_IMAGE_ID__: Docker image ID if available (e.g., "sha256:abc...")
// - __GIT_COMMIT_DATE__: commit date (e.g., "2026-06-05 10:30:00")
// - __APP_BUILD_TIME__: build timestamp (e.g., "2026-06-05T10:30:00.000Z")
```

### Display Format

**Main Display (always visible):**
```
v0.0.0 (git: abc1234)
```

Or if Docker build:
```
v0.0.0 (docker: sha256:abc...)
```

**Tooltip (on hover):**
```
Version: 0.0.0
git: abc1234
Date: 2026-06-05 10:30:00
Built: 6/5/2026, 10:30:00 AM
```

### Styling

- **Position:** Top-right corner of main header
- **Styling:** Monospace font, small text (0.75rem)
- **Color:** #666 (secondary gray) with hover effect
- **Tooltip:** Dark popup on hover, positioned above version display
- **Cursor:** Help cursor to indicate interactivity

### Updating Version

Update the `version` field in `src/Orchestra.Web/package.json`:

```json
{
  "name": "orchestra-web",
  "version": "0.1.0"
}
```

This version is automatically displayed at runtime without requiring a rebuild.

### Build Configuration

Version info is injected at build time via `vite.config.ts`:

```typescript
// Git commit info (extracted during build)
let gitCommitHash = execSync('git rev-parse --short HEAD').toString().trim()
let gitCommitDate = execSync('git log -1 --format=%ai').toString().trim()

// Docker image ID (from environment variable)
const dockerImageId = process.env.DOCKER_IMAGE_ID || 'unknown'

// Inject as build-time globals
export default defineConfig({
  define: {
    __GIT_COMMIT_HASH__: JSON.stringify(gitCommitHash),
    __GIT_COMMIT_DATE__: JSON.stringify(gitCommitDate),
    __DOCKER_IMAGE_ID__: JSON.stringify(dockerImageId),
    __APP_BUILD_TIME__: JSON.stringify(new Date().toISOString()),
  },
})
```

### Docker Builds

When building with Docker, pass the image ID:

```bash
# Using image hash
DOCKER_IMAGE_ID=$(docker build -q .) npm run build

# Or in Dockerfile
ARG DOCKER_IMAGE_ID=unknown
ENV DOCKER_IMAGE_ID=$DOCKER_IMAGE_ID
RUN npm run build

# Build with image ID
docker build --build-arg DOCKER_IMAGE_ID=myimage:v0.1.0 .
```

See `Dockerfile.example` for a complete Docker build example.

### Git-Based Builds

When building locally or in CI/CD without Docker:

1. Automatically extracts git commit hash: `git rev-parse --short HEAD`
2. Extracts commit date: `git log -1 --format=%ai`
3. Displays git hash in version indicator
4. Includes full metadata in tooltip

No additional configuration needed — the build process automatically detects git repo.

## Navigation Patterns

### Tab Navigation (Buttons)

```typescript
const navigate = useNavigate()

<button onClick={() => navigate({ to: '/jobs' })}>
  Jobs
</button>
```

Tabs are rendered conditionally — hidden when viewing detail pages like `/jobs/:jobId`.

### Link Navigation

For inline links to routes:

```typescript
import { Link } from '@tanstack/react-router'

<Link 
  to="/jobs/$jobId" 
  params={{ jobId: event.jobId }}
  style={{ color: '#58a6ff', textDecoration: 'underline' }}
>
  {event.jobId}
</Link>
```

### Programmatic Navigation

```typescript
const navigate = useNavigate()

// Simple navigation
navigate({ to: '/tasks' })

// With parameters
navigate({ to: '/jobs/$jobId', params: { jobId: selectedId } })

// With search params (query string)
navigate({ to: '/jobs', search: { filter: 'running' } })
```

## Router Architecture

### File Organization

```
src/
├── router.tsx          # Router configuration & route tree
├── App.tsx             # Root component with layout
├── main.tsx            # Bootstrap with RouterProvider
└── pages/
    ├── Dashboard.tsx
    ├── JobView.tsx
    ├── TaskBoard.tsx
    └── EventsFeed.tsx
```

### Router Setup

```typescript
// src/router.tsx
import { RootRoute, Route, createRouter } from '@tanstack/react-router'

// Define routes
const rootRoute = new RootRoute({ component: Root })

const jobsRoute = new Route({
  getParentRoute: () => rootRoute,
  path: '/jobs',
  component: Dashboard,
})

const jobDetailRoute = new Route({
  getParentRoute: () => rootRoute,
  path: '/jobs/$jobId',
  component: JobDetailView,
})

// Build route tree
const routeTree = rootRoute.addChildren([
  jobsRoute,
  jobDetailRoute,
  tasksRoute,
  eventsRoute,
])

// Create router
export const router = createRouter({ routeTree })

// Register with TypeScript for type safety
declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router
  }
}
```

### Root Component

```typescript
// src/App.tsx
function App() {
  const navigate = useNavigate()
  const location = useLocation()

  // Render layout
  return (
    <div>
      <header>
        {/* Logo, title, version */}
      </header>

      {/* Tab navigation (hidden on detail routes) */}
      {!location.pathname.includes('/jobs/') && (
        <nav>
          <TabButton label="Jobs" />
          <TabButton label="Tasks" />
          <TabButton label="Events" />
        </nav>
      )}

      {/* Render active route */}
      <Outlet />
    </div>
  )
}
```

## Adding New Routes

### Step 1: Create Page Component

```typescript
// src/pages/MyPage.tsx
export function MyPage() {
  return <div>My Page</div>
}
```

### Step 2: Define Route in router.tsx

```typescript
const myRoute = new Route({
  getParentRoute: () => rootRoute,
  path: '/mypage',
  component: MyPage,
})
```

### Step 3: Add to Route Tree

```typescript
const routeTree = rootRoute.addChildren([
  // ... existing routes
  myRoute,
])
```

### Step 4: Add Navigation (Optional)

Update tab navigation in `App.tsx` if it's a primary view:

```typescript
<TabButton 
  label="My Page" 
  active={currentTab === 'mypage'} 
  onClick={() => navigate({ to: '/mypage' })} 
/>
```

## Type Safety

TanStack Router provides full TypeScript support:

- Route paths are checked at definition time
- Parameters are type-safe — passing wrong params causes compile error
- Component props are inferred from route definition
- IDE autocomplete works for route paths and params

Example:

```typescript
// ✅ Correct — TypeScript knows jobId is required
navigate({ to: '/jobs/$jobId', params: { jobId: 'abc' } })

// ❌ Error — missing required parameter
navigate({ to: '/jobs/$jobId', params: {} })

// ❌ Error — unknown route
navigate({ to: '/invalid' })
```

## Search Params (Query Strings)

For optional filtering or state:

```typescript
// Define in route
const jobsRoute = new Route({
  getParentRoute: () => rootRoute,
  path: '/jobs',
  component: Dashboard,
  validateSearch: (search) => ({
    filter: search.filter || 'all',
    sort: search.sort || 'created',
  }),
})

// Navigate with search
navigate({ to: '/jobs', search: { filter: 'running', sort: 'updated' } })

// Access in component
const search = jobsRoute.useSearch()
console.log(search.filter) // 'running'
```

## Performance & Best Practices

### Code Splitting

Vite automatically code-splits by route. Each route is loaded on-demand.

### Preloading

Default preload strategy is `'intent'` — routes are preloaded when the user hovers over a link.

```typescript
export const router = createRouter({ 
  routeTree,
  defaultPreload: 'intent',  // 'intent' | 'render' | false
})
```

### Route Transitions

For smoother UX, consider showing a loading indicator during navigation:

```typescript
const [isPending, startTransition] = useTransition()

const handleNavigate = () => {
  startTransition(() => {
    navigate({ to: '/new-route' })
  })
}
```

## Testing Routes

### Unit Testing

```typescript
import { render } from '@testing-library/react'
import { RouterProvider } from '@tanstack/react-router'
import { router } from './router'

test('renders dashboard at /jobs', () => {
  router.navigate({ to: '/jobs' })
  const { getByText } = render(
    <RouterProvider router={router} />
  )
  expect(getByText('Jobs')).toBeInTheDocument()
})
```

### Manual Testing

```bash
# Start dev server
npm run dev

# Navigate manually
# http://localhost:5173/jobs
# http://localhost:5173/jobs/abc123
# http://localhost:5173/tasks
# http://localhost:5173/events
```

## Troubleshooting

### Version Display Issues

**Problem:** Version shows "unknown" for Docker/Git hash.

**Solution:**
- For **git builds:** Ensure you're in a git repository. Run `git log` to verify.
- For **Docker builds:** Pass `DOCKER_IMAGE_ID` as build argument: `docker build --build-arg DOCKER_IMAGE_ID=myimage:v1.0.0 .`
- Check `vite.config.ts` is correctly configured with `define` plugin
- Run `npm run build` to regenerate build-time variables

**Problem:** Tooltip shows "unknown" for dates/times.

**Solution:**
- Git date info requires `git log` command availability
- Build time is captured at build start — check build logs
- In non-git environments (Docker), these values may remain unknown

### Route Not Found

**Problem:** Navigating to a route results in 404 or blank page.

**Solution:**
1. Check route is defined in `router.tsx`
2. Verify route is added to `rootRoute.addChildren()`
3. Confirm component exists and exports default/named export
4. Run `npm run build` to check TypeScript errors

### Parameters Not Working

**Problem:** Route params don't appear in component.

**Solution:**
```typescript
// ✅ Correct — use useParams()
const { jobId } = jobDetailRoute.useParams()

// ❌ Wrong — trying to access from props
function JobView(props) {
  // props.jobId won't exist
}
```

### Navigation Not Updating URL

**Problem:** `navigate()` is called but URL doesn't change.

**Solution:**
1. Ensure you're in a React component (not a utility function)
2. Use `useNavigate()` hook, not navigation outside React
3. Check route path matches exactly (including `$` for params)

## Related Documents

- [events-feed-ui.md](./events-feed-ui.md) — Events feed implementation details
- [architecture.md](./architecture.md) — System architecture overview
- [src/Orchestra.Web/README.md](../src/Orchestra.Web/README.md) — Development guide

## Migration Notes

This routing system replaces the previous tab-based state management:

**Before (useState):**
```typescript
const [tab, setTab] = useState<Tab>('jobs')
const handleSelectJob = (id: string) => {
  setSelectedJobId(id)
  setTab('jobs')
}
```

**After (Router):**
```typescript
const navigate = useNavigate()
navigate({ to: '/jobs/$jobId', params: { jobId: id } })
```

Benefits:
- ✅ URL reflects current view
- ✅ Browser history works naturally
- ✅ URLs are shareable
- ✅ Deep linking works
- ✅ Type-safe parameters
