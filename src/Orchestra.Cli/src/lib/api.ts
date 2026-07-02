/**
 * HTTP client for the Orchestra API (native fetch).
 *
 * Token resolution order (see auth.resolveToken):
 *   1. opts.token (ORCA_TOKEN / --token — worker sandboxes)
 *   2. ~/.orca/token-cache.json (orca login)
 *   3. AzureCliCredential (local dev only; skipped when ORCA_JOB_ID is set)
 *
 * Commands should pass cfg.token from resolveConfig() so auth runs once per command.
 */

import { error } from "./output.ts";
import { resolveToken } from "./auth.ts";
import type { RequestOpts } from "../types.ts";

/** Make an API request and return the parsed JSON response. */
// API responses are dynamically shaped; callers read known fields off the result.
export async function request(apiUrl: string, path: string, opts: RequestOpts = {}): Promise<any> {
  const method = opts.method || "GET";
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json",
  };

  let token = opts.token;
  if (!token) {
    try {
      ({ token } = await resolveToken(apiUrl) as { token: string | undefined });
    } catch {
      /* auth module unavailable */
    }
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

  let res: Response;
  try {
    res = await fetch(url, {
      method,
      headers,
      body: opts.body ? JSON.stringify(opts.body) : undefined,
    });
  } catch (err) {
    return error(`Failed to connect to Orchestra API at ${apiUrl}: ${(err as Error).message}`);
  }

  if (res.status === 401) {
    error(
      'Unauthorized. Run "orca login", sign in with "az login" (after ./deploy.sh --entra), or set ORCA_TOKEN.',
      1,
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
