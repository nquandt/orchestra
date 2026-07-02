/**
 * Shared bunli option definitions and small handler helpers.
 *
 * `baseOptions` provides the `--api-url` / `--token` fallbacks (env vars take
 * precedence in getConfig) that every API-backed command accepts. Spread it into
 * a command's `options` object.
 */

import { option } from "@bunli/core";
import { z } from "zod";
import { getConfig, validateConfig } from "./config.ts";
import { resolveToken } from "./auth.ts";
import { error } from "./output.ts";
import type { Config } from "../types.ts";

export const baseOptions = {
  "api-url": option(z.string().optional(), { description: "Orchestra API URL (default: $ORCA_API_URL)" }),
  token: option(z.string().optional(), { description: "Auth token (default: $ORCA_TOKEN)" }),
};

/** Resolve config from flags, resolve auth once, and exit(2) if required fields are missing. */
export async function resolveConfig(
  flags: Record<string, unknown>,
  required: Array<keyof Config> = ["apiUrl"],
): Promise<Config> {
  const cfg = getConfig(flags);
  const err = validateConfig(cfg, required);
  if (err) error(err, 2);
  if (!cfg.token && cfg.apiUrl) {
    const { token } = await resolveToken(cfg.apiUrl);
    if (token) cfg.token = token;
  }
  return cfg;
}

/** Require a positional argument or exit(2) with a helpful message. */
export function requirePositional(positional: string[], index: number, name: string): string {
  const value = positional[index];
  if (!value) error(`Missing required argument <${name}>.`, 2);
  return value;
}
