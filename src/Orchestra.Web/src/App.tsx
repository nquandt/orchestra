import { TooltipProvider } from './components/ui';
import { AppShell } from './components/shell/AppShell';
import { AuthGuard } from './auth/AuthGuard';

/**
 * The root route's component: auth gate, app-wide providers, then the shell.
 *
 * The root-to-/sessions redirect that used to live here as a `navigate()` call
 * during render is now a route `beforeLoad` in `router.tsx`, where a redirect
 * belongs — redirecting from a render body fires the navigation as a side effect
 * of rendering, which React's strict mode runs twice.
 */
function App() {
  return (
    <AuthGuard>
      <TooltipProvider delayDuration={300} skipDelayDuration={0}>
        <AppShell />
      </TooltipProvider>
    </AuthGuard>
  );
}

export default App;
