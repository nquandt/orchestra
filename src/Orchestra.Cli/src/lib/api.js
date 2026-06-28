"use strict";

/**
 * HTTP client for the Orchestra API.
 * Uses native fetch (Node 20+).
 *
 * Token resolution order (see auth.resolveToken):
 *   1. opts.token (ORCA_TOKEN / --token — worker sandboxes)
 *   2. ~/.orca/token-cache.json (orca login)
 *   3. DefaultAzureCredential (local dev only; skipped when ORCA_JOB_ID is set)
 */

const { error } = require("./output");

/**
 * Make an API request.
 * @param {string} apiUrl — base URL (no trailing slash)
 * @param {string} path — e.g. "/api/tasks"
 * @param {object} opts
 * @param {string} [opts.method="GET"]
 * @param {any} [opts.body] — will be JSON-serialized
 * @param {string} [opts.token]
 * @param {Record<string, string>} [opts.query] — query parameters
 * @returns {Promise<any>} parsed JSON response
 */
async function request(apiUrl, path, opts = {}) {
  const method = opts.method || "GET";
  const headers = {
    "Content-Type": "application/json",
    Accept: "application/json",
  };

  let token = opts.token;
  if (!token) {
    try {
      const { resolveToken } = require("./auth");
      ({ token } = await resolveToken(apiUrl));
    } catch { /* auth module unavailable */ }
  }

  if (token) {
    headers["Authorization"] = `Bearer ${token}`;
  }

  let url = `${apiUrl}${path}`;
  if (opts.query) {
    const params = new URLSearchParams();
    for (const [k, v] of Object.entries(opts.query)) {
      if (v !== undefined && v !== null && v !== "") {
        params.set(k, String(v));
      }
    }
    const qs = params.toString();
    if (qs) url += `?${qs}`;
  }

  let res;
  try {
    res = await fetch(url, {
      method,
      headers,
      body: opts.body ? JSON.stringify(opts.body) : undefined,
    });
  } catch (err) {
    error(`Failed to connect to Orchestra API at ${apiUrl}: ${err.message}`);
  }

  if (res.status === 401) {
    error(
      'Unauthorized. Run "orca login", sign in with "az login" (after ./deploy.sh --entra), or set ORCA_TOKEN.',
      1
    );
  }

  if (res.status === 404) {
    error(`Not found: ${method} ${path}`, 1);
  }

  if (!res.ok) {
    let detail = "";
    try {
      const text = await res.text();
      detail = text.slice(0, 500);
    } catch {}
    error(`API error ${res.status}: ${method} ${path}\n${detail}`, 1);
  }

  if (res.status === 204) return null;

  try {
    return await res.json();
  } catch {
    return null;
  }
}

module.exports = { request };
