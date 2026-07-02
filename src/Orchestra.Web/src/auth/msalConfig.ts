import {
  PublicClientApplication,
  type IPublicClientApplication,
} from '@azure/msal-browser';

// ---------------------------------------------------------------------------
// Auth config shape returned by /api/auth/config
// ---------------------------------------------------------------------------
export interface AuthConfig {
  tenantId: string;
  clientId: string;
  scopes: string[];
}

// Module-level singletons set during bootstrap (main.tsx).
// Safe to import anywhere after bootstrap completes.
let _instance: IPublicClientApplication | null = null;
let _config: AuthConfig | null = null;

// ---------------------------------------------------------------------------
// Bootstrap — called once in main.tsx before React renders
// ---------------------------------------------------------------------------
export async function initializeMsal(): Promise<IPublicClientApplication> {
  const resp = await fetch('/api/auth/config');
  if (!resp.ok) throw new Error(`Failed to fetch auth config: ${resp.status}`);
  _config = (await resp.json()) as AuthConfig;

  const instance = new PublicClientApplication({
    auth: {
      clientId: _config.clientId,
      authority: `https://login.microsoftonline.com/${_config.tenantId}`,
      redirectUri: window.location.origin,
    },
    cache: {
      // localStorage is shared across tabs; sessionStorage is per-tab and forces re-login.
      cacheLocation: 'localStorage',
      storeAuthStateInCookie: false,
    },
  });

  await instance.initialize();
  _instance = instance;
  return instance;
}

// ---------------------------------------------------------------------------
// Accessors (throw if called before initializeMsal)
// ---------------------------------------------------------------------------
export function getMsalInstance(): IPublicClientApplication {
  if (!_instance) throw new Error('MSAL not initialized');
  return _instance;
}

export function getAuthConfig(): AuthConfig {
  if (!_config) throw new Error('Auth config not loaded');
  return _config;
}

// ---------------------------------------------------------------------------
// Acquire an access token silently for the current user.
// Used by api.ts to attach Bearer tokens to every request.
// ---------------------------------------------------------------------------
export async function getAccessToken(): Promise<string> {
  const instance = getMsalInstance();
  const config = getAuthConfig();
  const account = instance.getActiveAccount() ?? instance.getAllAccounts()[0];
  if (!account) throw new Error('No authenticated account');

  const result = await instance.acquireTokenSilent({
    scopes: config.scopes,
    account,
  });
  return result.accessToken;
}
