import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { RouterProvider } from '@tanstack/react-router'
import { MsalProvider } from '@azure/msal-react'
import './index.css'
import { router } from './router'
import { initializeMsal } from './auth/msalConfig'

async function bootstrap() {
  // Fetch /api/auth/config and initialize the MSAL PublicClientApplication
  // before React renders so every component has auth available from the start.
  const msalInstance = await initializeMsal();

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

  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <MsalProvider instance={msalInstance}>
        <RouterProvider router={router} />
      </MsalProvider>
    </StrictMode>
  );
}

bootstrap().catch(err => {
  // Minimal error page if auth config can't be loaded (e.g. API unreachable).
  document.getElementById('root')!.innerHTML = `
    <div style="padding:2rem;color:#ef4444;font-family:sans-serif">
      <strong>Failed to initialize Orchestra</strong><br/>${String(err.message)}
    </div>`;
});
