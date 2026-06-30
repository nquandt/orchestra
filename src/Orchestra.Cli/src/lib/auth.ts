/**
 * Entra ID authentication for the Orchestra CLI.
 *
 * Token resolution (see resolveToken):
 *   1. ORCA_TOKEN / --token (worker sandboxes — always injected by orchestrator)
 *   2. ~/.orca/token-cache.json (orca login device code flow)
 *   3. DefaultAzureCredential (local dev only — Azure CLI login, etc.)
 *
 * Worker sandboxes always have ORCA_TOKEN + ORCA_JOB_ID; steps 2–3 are skipped there.
 */

import * as msal from "@azure/msal-node";
import path from "node:path";
import os from "node:os";
import fs from "node:fs";
import type { AuthConfig, TokenSource } from "../types.ts";

const CACHE_PATH = path.join(os.homedir(), ".orca", "token-cache.json");

function isAzureAuthDisabled(): boolean {
  const v = process.env.ORCA_DISABLE_AZURE_AUTH;
  return v === "1" || v === "true";
}

/** True when running inside a worker sandbox (use ORCA_TOKEN only). */
export function isWorkerSandbox(): boolean {
  return Boolean(process.env.ORCA_JOB_ID);
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

/** Fetch MSAL config from the Orchestra API (anonymous endpoint). */
export async function fetchAuthConfig(apiUrl: string): Promise<AuthConfig> {
  const resp = await fetch(`${apiUrl}/api/auth/config`);
  if (!resp.ok) throw new Error(`Failed to fetch auth config from ${apiUrl}: ${resp.status}`);
  return resp.json() as Promise<AuthConfig>;
}

/** Build a cache plugin that persists the MSAL token cache to disk. */
function buildCachePlugin(): msal.ICachePlugin {
  return {
    beforeCacheAccess: async (ctx) => {
      try {
        if (fs.existsSync(CACHE_PATH)) {
          ctx.tokenCache.deserialize(fs.readFileSync(CACHE_PATH, "utf8"));
        }
      } catch {
        /* ignore corrupt cache */
      }
    },
    afterCacheAccess: async (ctx) => {
      if (ctx.cacheHasChanged) {
        try {
          fs.mkdirSync(path.dirname(CACHE_PATH), { recursive: true });
          fs.writeFileSync(CACHE_PATH, ctx.tokenCache.serialize());
        } catch {
          /* ignore write errors */
        }
      }
    },
  };
}

function createMsalApp(config: AuthConfig): msal.PublicClientApplication {
  return new msal.PublicClientApplication({
    auth: {
      clientId: config.clientId,
      authority: `https://login.microsoftonline.com/${config.tenantId}`,
    },
    cache: { cachePlugin: buildCachePlugin() },
    system: {
      loggerOptions: { logLevel: msal.LogLevel.Error },
    },
  });
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/** Interactive login via device code flow. */
export async function login(apiUrl: string): Promise<msal.AuthenticationResult> {
  const config = await fetchAuthConfig(apiUrl);
  const app = createMsalApp(config);

  const result = await app.acquireTokenByDeviceCode({
    scopes: config.scopes,
    deviceCodeCallback: (response) => {
      console.log("\n" + response.message + "\n");
    },
  });

  if (!result) throw new Error("Device code authentication returned no result");
  return result;
}

export async function logout(): Promise<void> {
  if (fs.existsSync(CACHE_PATH)) {
    fs.rmSync(CACHE_PATH);
  }
}

export async function getStoredToken(apiUrl: string): Promise<string | null> {
  if (!fs.existsSync(CACHE_PATH)) return null;
  try {
    const config = await fetchAuthConfig(apiUrl);
    const app = createMsalApp(config);
    const accounts = await app.getTokenCache().getAllAccounts();
    if (!accounts.length) return null;

    const result = await app.acquireTokenSilent({
      scopes: config.scopes,
      account: accounts[0],
    });
    return result?.accessToken ?? null;
  } catch {
    return null;
  }
}

/**
 * Local dev fallback: DefaultAzureCredential (Azure CLI login after deploy.sh --entra).
 * Not used in worker sandboxes.
 */
export async function getAzureCredentialToken(apiUrl: string): Promise<string | null> {
  if (isWorkerSandbox() || process.env.ORCA_TOKEN || isAzureAuthDisabled()) {
    return null;
  }

  try {
    const config = await fetchAuthConfig(apiUrl);
    const { DefaultAzureCredential } = await import("@azure/identity");
    const credential = new DefaultAzureCredential();
    // AzureCliCredential converts a scope to az's --resource by stripping only a
    // trailing "/.default". A "/user_impersonation" scope would be passed through
    // verbatim as --resource api://<id>/user_impersonation, which Entra rejects
    // (AADSTS500011). Request the resource's "/.default" scope so the conversion
    // yields the correct --resource api://<id>. MSAL/device-code paths still use
    // the raw user_impersonation scope from config.scopes.
    const azureScopes = config.scopes.map((s) => s.replace(/\/[^/]+$/, "/.default"));
    const result = await credential.getToken(azureScopes);
    return result?.token ?? null;
  } catch {
    return null;
  }
}

/** Resolve an API access token and its source. */
export async function resolveToken(
  apiUrl: string,
  explicitToken = "",
): Promise<{ token: string | null; source: TokenSource }> {
  if (explicitToken) {
    return { token: explicitToken, source: "explicit" };
  }

  const cached = await getStoredToken(apiUrl);
  if (cached) {
    return { token: cached, source: "orca-login" };
  }

  const azure = await getAzureCredentialToken(apiUrl);
  if (azure) {
    return { token: azure, source: "azure-credential" };
  }

  return { token: null, source: null };
}

export async function getCachedAccount(apiUrl: string): Promise<msal.AccountInfo | null> {
  if (!fs.existsSync(CACHE_PATH)) return null;
  try {
    const config = await fetchAuthConfig(apiUrl);
    const app = createMsalApp(config);
    const accounts = await app.getTokenCache().getAllAccounts();
    return accounts[0] ?? null;
  } catch {
    return null;
  }
}
