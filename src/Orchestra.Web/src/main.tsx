import { createRoot } from 'react-dom/client'
import { RouterProvider } from '@tanstack/react-router'
import { QueryClientProvider } from '@tanstack/react-query'
import { MsalProvider } from '@azure/msal-react'
import './index.css'
import { router } from './router'
import { createQueryClient } from './lib/queryClient'
import { initializeMsal } from './auth/msalConfig'

async function bootstrap() {
  // Fetch /api/auth/config and initialize the MSAL PublicClientApplication
  // before React renders so every component has auth available from the start.
  //
  // Null means the API is using local-dev header auth: there is no Entra tenant, and constructing
  // MSAL with an empty clientId throws — which is exactly how this used to fail on the local stack,
  // rendering "Failed to initialize Orchestra" instead of the portal.
  const msalInstance = await initializeMsal();

  if (msalInstance) {
    // Process any redirect response that came back from Entra ID login.
    const redirectResult = await msalInstance.handleRedirectPromise();
    if (redirectResult?.account) {
      msalInstance.setActiveAccount(redirectResult.account);
    } else {
      const accounts = msalInstance.getAllAccounts();
      if (accounts.length > 0) {
        msalInstance.setActiveAccount(accounts[0]);
      }
    }
  }

  // Created after auth config is known, so nothing can issue a query before the
  // portal knows which identity scheme it is using.
  const app = (
    <QueryClientProvider client={createQueryClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  );

  // ---------------------------------------------------------------------------
  // StrictMode is deliberately OFF. Do not re-enable it without re-testing the
  // session transcript by hand.
  //
  // assistant-ui's external-store runtime does not survive StrictMode's simulated
  // unmount/remount: the runtime core keeps its messages (thread.getState() is
  // correct, and so is the store scope's own thread.messages.length), but
  // ThreadPrimitive.Messages renders nothing at all. Confirmed on 0.15.1 and
  // 0.15.2 under React 19.2, and it reproduces with StrictMode alone — flipping
  // this back to <StrictMode> empties the transcript, flipping it away restores
  // it, with no other change.
  //
  // This only ever affected development: React strips StrictMode's double
  // invocation from production builds, so the deployed portal renders correctly
  // either way. That is exactly what made it dangerous — the symptom appears only
  // where we work, and it looks like the library is broken outright rather than
  // like a dev-only interaction.
  //
  // The cost is real: we lose StrictMode's double-invoked effects, which is the
  // check that catches missing cleanup. Recorded as a debt in the web handoff;
  // revisit when assistant-ui fixes it.
  // ---------------------------------------------------------------------------
  createRoot(document.getElementById('root')!).render(
    <>
      {/* MsalProvider is skipped entirely in local-dev mode — it requires an instance, and
          AuthGuard takes its non-MSAL branch there, so nothing below calls a useMsal hook. */}
      {msalInstance ? <MsalProvider instance={msalInstance}>{app}</MsalProvider> : app}
    </>
  );
}

bootstrap().catch(err => {
  // Minimal error page if auth config can't be loaded (e.g. API unreachable).
  //
  // The one place in the app allowed to name a colour. This runs before React
  // mounts and, on an early enough failure, before the stylesheet has applied —
  // so a design token would resolve to nothing and the message would be invisible
  // against the page. A literal is the only thing guaranteed to render here.
  document.getElementById('root')!.innerHTML = `
    <div style="padding:2rem;color:#ef4444;font-family:sans-serif">
      <strong>Failed to initialize Orchestra</strong><br/>${String(err.message)}
    </div>`;
});
