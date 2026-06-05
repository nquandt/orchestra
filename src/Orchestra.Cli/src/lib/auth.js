"use strict";

/**
 * Entra ID authentication for the Orchestra CLI.
 *
 * Uses the OAuth 2.0 Device Code flow (RFC 8628) — the right choice for CLIs
 * because it requires no embedded secret and works without a browser on the
 * same machine.
 *
 * Tokens are cached at ~/.orca/token-cache.json and refreshed silently via
 * the stored refresh token on subsequent calls.
 *
 * ORCA_TOKEN (injected into worker sandboxes by the orchestrator) always takes
 * precedence and bypasses this module entirely.
 */

const msal = require("@azure/msal-node");
const path = require("path");
const os = require("os");
const fs = require("fs");

const CACHE_PATH = path.join(os.homedir(), ".orca", "token-cache.json");

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

/** Fetch MSAL config from the Orchestra API (anonymous endpoint). */
async function fetchAuthConfig(apiUrl) {
  const resp = await fetch(`${apiUrl}/api/auth/config`);
  if (!resp.ok) throw new Error(`Failed to fetch auth config from ${apiUrl}: ${resp.status}`);
  return resp.json();
}

/** Build a cache plugin that persists the MSAL token cache to disk. */
function buildCachePlugin() {
  return {
    beforeCacheAccess: async (ctx) => {
      try {
        if (fs.existsSync(CACHE_PATH)) {
          ctx.tokenCache.deserialize(fs.readFileSync(CACHE_PATH, "utf8"));
        }
      } catch { /* ignore corrupt cache */ }
    },
    afterCacheAccess: async (ctx) => {
      if (ctx.cacheHasChanged) {
        try {
          fs.mkdirSync(path.dirname(CACHE_PATH), { recursive: true });
          fs.writeFileSync(CACHE_PATH, ctx.tokenCache.serialize());
        } catch { /* ignore write errors */ }
      }
    },
  };
}

function createMsalApp(config) {
  return new msal.PublicClientApplication({
    auth: {
      clientId: config.clientId,
      authority: `https://login.microsoftonline.com/${config.tenantId}`,
    },
    cache: { cachePlugin: buildCachePlugin() },
    system: {
      // Suppress MSAL's verbose internal logging
      loggerOptions: { logLevel: msal.LogLevel.Error },
    },
  });
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Interactive login via device code flow.
 * Prints the device code message to stdout, waits for the user to authenticate
 * in a browser, then stores the token cache to disk.
 *
 * @returns {Promise<msal.AuthenticationResult>} the full auth result
 */
async function login(apiUrl) {
  const config = await fetchAuthConfig(apiUrl);
  const app = createMsalApp(config);

  const result = await app.acquireTokenByDeviceCode({
    scopes: config.scopes,
    deviceCodeCallback: (response) => {
      // response.message is the human-readable "open browser and enter code" prompt
      console.log("\n" + response.message + "\n");
    },
  });

  return result;
}

/**
 * Remove the stored token cache, effectively logging the user out.
 */
async function logout() {
  if (fs.existsSync(CACHE_PATH)) {
    fs.rmSync(CACHE_PATH);
  }
}

/**
 * Try to acquire a valid access token from the cache (silent refresh).
 * Returns null if no cached credentials exist or refresh fails.
 * This is called automatically by api.js when ORCA_TOKEN is not set.
 *
 * @param {string} apiUrl
 * @returns {Promise<string|null>}
 */
async function getStoredToken(apiUrl) {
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
    // Refresh token expired or other silent error — user needs to re-login
    return null;
  }
}

/**
 * Return the name/username from the cached account, or null if not logged in.
 * Used by `orca whoami`.
 */
async function getCachedAccount(apiUrl) {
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

module.exports = { login, logout, getStoredToken, getCachedAccount, fetchAuthConfig };
