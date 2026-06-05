# Orchestra Web UI

The Orchestra Web UI is a React + TypeScript application for monitoring and managing distributed agent orchestration jobs, tasks, and events.

## Technology Stack

- **Framework:** React 19.2
- **Language:** TypeScript 6.0
- **Build Tool:** Vite 8.0
- **Routing:** TanStack Router
- **Styling:** CSS-in-JS (inline styles)

## Project Structure

```
src/
├── App.tsx                 # Root component with layout & routing
├── main.tsx               # Application entry point
├── router.tsx             # TanStack Router configuration
├── index.css              # Global styles
├── pages/
│   ├── Dashboard.tsx      # Jobs list view
│   ├── JobView.tsx        # Individual job details
│   ├── TaskBoard.tsx      # Task kanban board
│   └── EventsFeed.tsx     # Real-time event stream
└── services/
    └── api.ts             # API client
```

## Running the Application

```bash
# Development server (with HMR)
npm run dev

# Build for production
npm run build

# Preview production build
npm run preview

# Lint code
npm lint
```

The dev server runs on port 5173 (or `$PORT` environment variable).

## Routing Architecture

### URL-Based Navigation

All navigation in the application is URL-based, powered by TanStack Router. This provides:

- **Bookmarkable URLs** — Users can share direct links to any section
- **Browser history** — Back/forward buttons work naturally
- **Deep linking** — Load the app at any route
- **Type-safe params** — Route parameters are type-checked at compile time

### Routes

| Path | Component | Purpose |
|------|-----------|---------|
| `/jobs` | Dashboard | List all jobs with filters and creation form |
| `/jobs/:jobId` | JobView | View detailed job status, conversation, and logs |
| `/tasks` | TaskBoard | Kanban board of tasks across all statuses |
| `/events` | EventsFeed | Real-time event stream from all jobs |

### Default Route

The root path `/` automatically redirects to `/jobs`.

## Version Display

The application displays a version indicator in the top-right corner combining package version with build metadata.

**Display format:** `v{version} ({source}: {hash})`

Example: `v0.0.0 (git: abc1234)`

### Version Sources

- **Package version** — From `package.json` `version` field
- **Git commit hash** — Auto-detected from git repository (`git rev-parse --short HEAD`)
- **Docker image ID** — Passed via `DOCKER_IMAGE_ID` environment variable at build time
- **Commit date** — From git log (`git log -1 --format=%ai`)
- **Build time** — Captured at build start

### Hover Tooltip

Hover over the version indicator to see full build metadata:
```
Version: 0.0.0
git: abc1234def5
Date: 2026-06-05 10:30:00
Built: 6/5/2026, 10:30:00 AM
```

### Updating Version

```json
// src/Orchestra.Web/package.json
{
  "version": "0.1.0"
}
```

### Docker Builds

Pass image ID to build:

```bash
docker build --build-arg DOCKER_IMAGE_ID=myimage:v0.1.0 .
```

See `Dockerfile.example` for complete Docker configuration.

## Navigation Guide

### Tab Navigation

Tabs are implemented as buttons that use `useNavigate()` to update the URL:

```typescript
const navigate = useNavigate()
<button onClick={() => navigate({ to: '/jobs' })}>Jobs</button>
```

### Link Navigation

For clickable elements that link to routes:

```typescript
import { Link } from '@tanstack/react-router'

<Link to="/jobs/$jobId" params={{ jobId: id }}>
  View Job {id}
</Link>
```

### Programmatic Navigation

```typescript
const navigate = useNavigate()

// Navigate to a route
navigate({ to: '/jobs' })

// Navigate with params
navigate({ to: '/jobs/$jobId', params: { jobId: 'abc123' } })
```

## Building Routes

All routes are defined in `src/router.tsx`:

```typescript
// Define a route
const jobsRoute = new Route({
  getParentRoute: () => rootRoute,
  path: '/jobs',
  component: Dashboard,
})

// Add to route tree
const routeTree = rootRoute.addChildren([
  jobsRoute,
  jobDetailRoute,
  tasksRoute,
  eventsRoute,
])

// Create router
export const router = createRouter({ routeTree })
```

## API Integration

The application connects to a backend API server via the `/api` proxy defined in `vite.config.ts`.

**API endpoints are configured via environment variables:**

```bash
# Aspire: looks for services__api__https__0 or services__api__http__0
# Fallback: http://localhost:5013
```

All API calls are defined in `src/services/api.ts`.

## Development Workflow

### Adding a New Page

1. Create component in `src/pages/NewPage.tsx`
2. Export as a named export
3. Add route in `src/router.tsx`:
   ```typescript
   const newRoute = new Route({
     getParentRoute: () => rootRoute,
     path: '/new',
     component: NewPage,
   })
   ```
4. Add to route tree and nav tabs in `App.tsx`

### Navigation Changes

- **Tab navigation:** Edit `TabButton` rendering in `App.tsx`
- **Route structure:** Modify `src/router.tsx`
- **URL formatting:** Change `path` property in route definitions

### Styling

Currently uses inline CSS-in-JS objects. For consistency, style objects are defined as constants:

```typescript
const th: React.CSSProperties = { 
  textAlign: 'left', 
  padding: '8px', 
  borderBottom: '2px solid #444' 
}
```

## Type Safety

This project uses TypeScript with strict mode enabled. All:
- Routes are type-checked by TanStack Router
- Route parameters must match defined paths
- API responses are typed via service definitions
- Component props are explicitly typed

## Browser Support

The application uses standard React 19 and browser APIs. Target support:
- Chrome/Edge 90+
- Firefox 88+
- Safari 14+

## Performance Considerations

- **Code splitting:** Vite automatically splits code by route
- **Lazy loading:** Routes use default preload strategy
- **API polling:** Most pages auto-refresh (check individual components)
- **Real-time:** EventsFeed uses WebSocket subscriptions where available

## Testing

Currently no automated tests are configured. To add tests:

1. Install testing library:
   ```bash
   npm install -D vitest @testing-library/react
   ```

2. Configure in `vite.config.ts`
3. Create `.test.tsx` files alongside components

## Troubleshooting

### Routes Not Working
- Ensure route is added to route tree in `router.tsx`
- Check TypeScript compilation: `npm run build`
- Verify browser history is enabled (no hash routing)

### API Calls Failing
- Check dev server is running (`npm run dev`)
- Verify backend API URL in `vite.config.ts` proxy
- Check browser Network tab for failed requests

### Styling Issues
- Inline styles are scoped per component
- Use existing color variables (#58a6ff for links, #8b949e for secondary text)
- Check `index.css` for global styles (currently dark theme)

## See Also

- [Architecture Document](../../docs/architecture/ui.md) — Detailed UI architecture and design decisions
- [TanStack Router Docs](https://tanstack.com/router/latest/docs/overview) — Official routing documentation
- Backend API Documentation — See orchestration patterns and API specs
