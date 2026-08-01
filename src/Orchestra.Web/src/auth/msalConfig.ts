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
  /**
   * The API is running the Development-only header seam (LocalDevAuthGate, debt D-6), so the portal
   * should identify the caller with `X-Local-Dev-Subject` instead of an MSAL bearer token.
   *
   * Never true in a deployed environment: the server gates it on Development AND an explicit
   * configuration flag, and a conformance test pins that.
   */
  localDevAuth?: boolean;
}

// ---------------------------------------------------------------------------
// Local-dev identity
//
// The mirror of the server's header seam. Without it the portal is unusable on a machine with no
// Entra tenant: MSAL cannot initialize with an empty clientId, so bootstrap fails outright.
//
// The subject lives in localStorage rather than in memory so a reload keeps you signed in, and so two
// browser profiles can be two different people — which is the whole point, since every human-facing
// rule in access control needs two people to demonstrate.
// ---------------------------------------------------------------------------

const LOCAL_DEV_SUBJECT_KEY = 'orchestra.localDevSubject';

/** True when the API told us to use header identity. Only ever true locally. */
export function isLocalDevAuth(): boolean {
  return _config?.localDevAuth === true;
}

export function getLocalDevSubject(): string | null {
  return localStorage.getItem(LOCAL_DEV_SUBJECT_KEY);
}

export function setLocalDevSubject(subject: string): void {
  localStorage.setItem(LOCAL_DEV_SUBJECT_KEY, subject);
}

export function clearLocalDevSubject(): void {
  localStorage.removeItem(LOCAL_DEV_SUBJECT_KEY);
}

/**
 * Headers identifying the caller in local-dev mode, or `{}` in every other case.
 *
 * Returns nothing at all unless the API reported `localDevAuth`, so this cannot start sending an
 * identity header at a deployed API even if a stale subject is left in localStorage.
 */
export function localDevAuthHeaders(): Record<string, string> {
  if (!isLocalDevAuth()) return {};
  const subject = getLocalDevSubject();
  return subject ? { 'X-Local-Dev-Subject': subject } : {};
}

// Module-level singletons set during bootstrap (main.tsx).
// Safe to import anywhere after bootstrap completes.
let _instance: IPublicClientApplication | null = null;
let _config: AuthConfig | null = null;

// ---------------------------------------------------------------------------
// Bootstrap — called once in main.tsx before React renders
// ---------------------------------------------------------------------------
/**
 * Loads auth config and, unless the API is in local-dev mode, initializes MSAL.
 *
 * Returns null in local-dev mode: there is no Entra tenant to talk to, and constructing a
 * PublicClientApplication with an empty clientId throws — which is exactly how the portal used to
 * die at bootstrap on the local stack.
 */
export async function initializeMsal(): Promise<IPublicClientApplication | null> {
  const resp = await fetch('/api/auth/config');
  if (!resp.ok) throw new Error(`Failed to fetch auth config: ${resp.status}`);
  _config = (await resp.json()) as AuthConfig;

  if (_config.localDevAuth) return null;

  if (!_config.clientId) {
    throw new Error(
      'No Entra clientId is configured and local-dev auth is off, so there is no way to sign in. ' +
      'Set AzureAd:ClientId, or run with Orchestra__LocalDev__AuthEnabled=true in Development.',
    );
  }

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
  if (!_instance) {
    throw new Error(
      isLocalDevAuth()
        ? 'MSAL is not initialized because the API is using local-dev header auth.'
        : 'MSAL not initialized',
    );
  }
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
  // In local-dev mode there is no token, and callers must fall back to the identity header. Throwing
  // is the contract every caller already handles — they treat it as "not authenticated".
  if (isLocalDevAuth()) throw new Error('Local-dev auth is in use: there is no bearer token');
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
