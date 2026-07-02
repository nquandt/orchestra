/**
 * Entra ID authentication for the Orchestra CLI.
 *
 * Token resolution (see resolveToken):
 *   1. ORCA_TOKEN / --token (worker sandboxes — always injected by orchestrator)
 *   2. ~/.orca/token-cache.json (orca login device code flow)
 *   3. AzureCliCredential (local dev only — az login after deploy.sh --entra)
 *
 * Tokens are cached in-process for the command lifetime and on disk for az login
 * (~/.orca/azure-cli-token.json). resolveConfig() resolves once per command.
 *
 * Worker sandboxes always have ORCA_TOKEN + ORCA_JOB_ID; steps 2–3 are skipped there.
 */

import * as msal from "@azure/msal-node";
import type { AccessToken } from "@azure/identity";
import path from "node:path";
import os from "node:os";
import fs from "node:fs";
import type { AuthConfig, TokenSource } from "../types.ts";

const ORCA_DIR = path.join(os.homedir(), ".orca");
const CACHE_PATH = path.join(ORCA_DIR, "token-cache.json");
const AZURE_CLI_TOKEN_PATH = path.join(ORCA_DIR, "azure-cli-token.json");

/** Refresh tokens this many ms before expiry. */
const EXPIRY_BUFFER_MS = 5 * 60 * 1000;

interface TokenResult {
  token: string;
  expiresOnTimestamp: number;
}

interface MemoryTokenCache {
  apiUrl: string;
  token: string;
  source: Exclude<TokenSource, "explicit" | null>;
  expiresOnTimestamp: number;
}

interface AzureCliTokenDiskEntry {
  apiUrl: string;
  scopes: string[];
  token: string;
  expiresOnTimestamp: number;
}

let memoryCache: MemoryTokenCache | null = null;
let azureCliCredential: import("@azure/identity").AzureCliCredential | null = null;
const authConfigCache = new Map<string, AuthConfig>();

function isAzureAuthDisabled(): boolean {
  const v = process.env.ORCA_DISABLE_AZURE_AUTH;
  return v === "1" || v === "true";
}

/** True when running inside a worker sandbox (use ORCA_TOKEN only). */
export function isWorkerSandbox(): boolean {
  return Boolean(process.env.ORCA_JOB_ID);
}

function normalizeApiUrl(apiUrl: string): string {
  return apiUrl.replace(/\/+$/, "");
}

function isTokenFresh(expiresOnTimestamp: number): boolean {
  return Date.now() < expiresOnTimestamp - EXPIRY_BUFFER_MS;
}

function setMemoryCache(
  apiUrl: string,
  token: string,
  source: Exclude<TokenSource, "explicit" | null>,
  expiresOnTimestamp: number,
): void {
  memoryCache = {
    apiUrl: normalizeApiUrl(apiUrl),
    token,
    source,
    expiresOnTimestamp,
  };
}

function getMemoryCache(apiUrl: string, source: Exclude<TokenSource, "explicit" | null>): string | null {
  if (!memoryCache) return null;
  if (memoryCache.apiUrl !== normalizeApiUrl(apiUrl)) return null;
  if (memoryCache.source !== source) return null;
  if (!isTokenFresh(memoryCache.expiresOnTimestamp)) return null;
  return memoryCache.token;
}

/** Clear in-process token and auth-config caches (logout / login). */
export function clearTokenCaches(): void {
  memoryCache = null;
  authConfigCache.clear();
  azureCliCredential = null;
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

/** Fetch MSAL config from the Orchestra API (anonymous endpoint). */
export async function fetchAuthConfig(apiUrl: string): Promise<AuthConfig> {
  const key = normalizeApiUrl(apiUrl);
  const cached = authConfigCache.get(key);
  if (cached) return cached;

  const resp = await fetch(`${key}/api/auth/config`);
  if (!resp.ok) throw new Error(`Failed to fetch auth config from ${key}: ${resp.status}`);
  const config = (await resp.json()) as AuthConfig;
  authConfigCache.set(key, config);
  return config;
}

function toAzureScopes(scopes: string[]): string[] {
  // AzureCliCredential converts a scope to az's --resource by stripping only a
  // trailing "/.default". A "/user_impersonation" scope would be passed through
  // verbatim as --resource api://<id>/user_impersonation, which Entra rejects
  // (AADSTS500011). Request the resource's "/.default" scope so the conversion
  // yields the correct --resource api://<id>. MSAL/device-code paths still use
  // the raw user_impersonation scope from config.scopes.
  return scopes.map((s) => s.replace(/\/[^/]+$/, "/.default"));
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

function readAzureCliDiskCache(apiUrl: string, scopes: string[]): TokenResult | null {
  if (!fs.existsSync(AZURE_CLI_TOKEN_PATH)) return null;
  try {
    const entry = JSON.parse(fs.readFileSync(AZURE_CLI_TOKEN_PATH, "utf8")) as AzureCliTokenDiskEntry;
    if (entry.apiUrl !== normalizeApiUrl(apiUrl)) return null;
    if (JSON.stringify(entry.scopes) !== JSON.stringify(scopes)) return null;
    if (!entry.token || !isTokenFresh(entry.expiresOnTimestamp)) return null;
    return { token: entry.token, expiresOnTimestamp: entry.expiresOnTimestamp };
  } catch {
    return null;
  }
}

function writeAzureCliDiskCache(
  apiUrl: string,
  scopes: string[],
  token: string,
  expiresOnTimestamp: number,
): void {
  try {
    fs.mkdirSync(ORCA_DIR, { recursive: true });
    const entry: AzureCliTokenDiskEntry = {
      apiUrl: normalizeApiUrl(apiUrl),
      scopes,
      token,
      expiresOnTimestamp,
    };
    fs.writeFileSync(AZURE_CLI_TOKEN_PATH, JSON.stringify(entry));
  } catch {
    /* ignore write errors */
  }
}

async function getAzureCliCredential(): Promise<import("@azure/identity").AzureCliCredential> {
  if (!azureCliCredential) {
    const { AzureCliCredential } = await import("@azure/identity");
    azureCliCredential = new AzureCliCredential();
  }
  return azureCliCredential;
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/** Interactive login via device code flow. */
export async function login(apiUrl: string): Promise<msal.AuthenticationResult> {
  clearTokenCaches();
  if (fs.existsSync(AZURE_CLI_TOKEN_PATH)) {
    fs.rmSync(AZURE_CLI_TOKEN_PATH);
  }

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
  clearTokenCaches();
  if (fs.existsSync(CACHE_PATH)) {
    fs.rmSync(CACHE_PATH);
  }
  if (fs.existsSync(AZURE_CLI_TOKEN_PATH)) {
    fs.rmSync(AZURE_CLI_TOKEN_PATH);
  }
}

async function getStoredToken(apiUrl: string): Promise<TokenResult | null> {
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
    if (!result?.accessToken) return null;
    return {
      token: result.accessToken,
      expiresOnTimestamp: result.expiresOn?.getTime() ?? Date.now() + 3600_000,
    };
  } catch {
    return null;
  }
}

/**
 * Local dev fallback: AzureCliCredential (az login after deploy.sh --entra).
 * Not used in worker sandboxes.
 */
async function fetchAzureCliToken(apiUrl: string): Promise<TokenResult | null> {
  if (isWorkerSandbox() || process.env.ORCA_TOKEN || isAzureAuthDisabled()) {
    return null;
  }

  try {
    const config = await fetchAuthConfig(apiUrl);
    const azureScopes = toAzureScopes(config.scopes);

    const cached = readAzureCliDiskCache(apiUrl, azureScopes);
    if (cached) return cached;

    const credential = await getAzureCliCredential();
    const result: AccessToken | null = await credential.getToken(azureScopes);
    if (!result?.token) return null;

    writeAzureCliDiskCache(apiUrl, azureScopes, result.token, result.expiresOnTimestamp);
    return { token: result.token, expiresOnTimestamp: result.expiresOnTimestamp };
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

  const msalToken = await getStoredToken(apiUrl);
  if (msalToken) {
    setMemoryCache(apiUrl, msalToken.token, "orca-login", msalToken.expiresOnTimestamp);
    return { token: msalToken.token, source: "orca-login" };
  }

  const cachedAzure = getMemoryCache(apiUrl, "azure-credential");
  if (cachedAzure) {
    return { token: cachedAzure, source: "azure-credential" };
  }

  const azureToken = await fetchAzureCliToken(apiUrl);
  if (azureToken) {
    setMemoryCache(apiUrl, azureToken.token, "azure-credential", azureToken.expiresOnTimestamp);
    return { token: azureToken.token, source: "azure-credential" };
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
