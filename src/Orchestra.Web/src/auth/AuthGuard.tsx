import { useEffect } from 'react';
import { useIsAuthenticated, useMsal } from '@azure/msal-react';
import { InteractionStatus } from '@azure/msal-browser';
import { getAuthConfig, getLocalDevSubject, isLocalDevAuth } from './msalConfig';
import { LocalDevSignIn } from './LocalDevSignIn';

/**
 * Wraps the entire app. Unauthenticated users are immediately redirected to
 * the Entra ID login page. A minimal loading state is shown while the redirect
 * is in flight so nothing sensitive renders before auth completes.
 *
 * On the local stack there is no Entra tenant to redirect to, so identity comes from the API's
 * Development-only header seam instead and this renders a subject picker. That branch is unreachable
 * unless the API itself reports `localDevAuth`.
 */
export function AuthGuard({ children }: { children: React.ReactNode }) {
  // Hooks run unconditionally — the local-dev branch is taken after them, never around them.
  return isLocalDevAuth() ? <LocalDevGuard>{children}</LocalDevGuard> : <MsalGuard>{children}</MsalGuard>;
}

function LocalDevGuard({ children }: { children: React.ReactNode }) {
  return getLocalDevSubject() ? <>{children}</> : <LocalDevSignIn />;
}

function MsalGuard({ children }: { children: React.ReactNode }) {
  const { instance, inProgress } = useMsal();
  const isAuthenticated = useIsAuthenticated();

  useEffect(() => {
    if (!isAuthenticated && inProgress === InteractionStatus.None) {
      instance.loginRedirect({
        scopes: getAuthConfig().scopes,
      });
    }
  }, [isAuthenticated, inProgress, instance]);

  if (!isAuthenticated) {
    return (
      <div style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        height: '100vh',
        color: '#8b949e',
        fontFamily: 'sans-serif',
        gap: '0.5rem',
      }}>
        <span style={{ fontSize: '1.25rem' }}>🎵</span>
        <span>Redirecting to sign-in…</span>
      </div>
    );
  }

  return <>{children}</>;
}
