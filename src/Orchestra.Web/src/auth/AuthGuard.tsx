import { useEffect } from 'react';
import { useIsAuthenticated, useMsal } from '@azure/msal-react';
import { InteractionStatus } from '@azure/msal-browser';
import { getAuthConfig } from './msalConfig';

/**
 * Wraps the entire app. Unauthenticated users are immediately redirected to
 * the Entra ID login page. A minimal loading state is shown while the redirect
 * is in flight so nothing sensitive renders before auth completes.
 */
export function AuthGuard({ children }: { children: React.ReactNode }) {
  const { instance, inProgress } = useMsal();
  const isAuthenticated = useIsAuthenticated();

  useEffect(() => {
    if (!isAuthenticated && inProgress === InteractionStatus.None) {
      instance.loginRedirect({
        scopes: getAuthConfig().scopes,
        prompt: 'select_account',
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
