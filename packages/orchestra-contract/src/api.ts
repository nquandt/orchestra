import { z } from "zod";

/** The error codes of the Orchestra API (V4 `ProjectsErrors` and the "404 not 403" rule of identity). */
export const ERROR_CODES = [
  "unauthorized",
  "forbidden",
  "not_found",
  "invalid_input",
  "secret_detected",
  "invalid_state",
  "conflict",
  "limit_reached",
  "git_login_missing",
  "repo_unreachable",
  "host_unavailable",
  "last_owner",
  "version_conflict",
  "invalid_transition",
  "cross_project",
  "cycle_detected",
  "already_claimed",
  "dependency_open",
  "session_mismatch",
  "claim_lost",
  "invalid_reason",
  "self_complete",
  // Another shared project has this key or this name (project keys, docs/design/project-agents.md §4).
  "key_taken",
  "name_taken",
  "unavailable",
  "internal",
] as const;
export const ErrorCode = z.enum(ERROR_CODES);
export type ErrorCode = z.infer<typeof ErrorCode>;

/** Every error has this body (the same shape as sand's API). */
export const ApiError = z.object({ error: z.object({ code: ErrorCode, message: z.string() }) });
export type ApiError = z.infer<typeof ApiError>;

/** `GET /healthz`. No sign-in. */
export const Health = z.object({ ok: z.boolean(), db: z.enum(["ok", "error"]), version: z.string() });
export type Health = z.infer<typeof Health>;

/** `GET /v1/me`. */
export const Me = z.object({ id: z.string(), login: z.string(), tenant: z.string() });
export type Me = z.infer<typeof Me>;

/**
 * `GET /v1/config`: how the web app signs in. No sign-in; all values are public.
 * `entra`: the authorization code flow with PKCE (`EntraSignIn` of @orchestra/client-core).
 * `dev`: a local test only; the service refuses this mode when ORCHESTRA_PRODUCTION is set.
 */
export const WebConfig = z.object({
  version: z.string(),
  auth: z.discriminatedUnion("mode", [
    z.object({ mode: z.literal("entra"), tenantId: z.string(), clientId: z.string(), scope: z.string() }),
    z.object({ mode: z.literal("dev") }),
  ]),
  sand: z.object({ apiUrl: z.string().nullable(), webUrl: z.string().nullable(), userScope: z.string().nullable() }).optional(),
});
export type WebConfig = z.infer<typeof WebConfig>;

/** The token of the dev sign-in: "dev:<user id>". Only a service in dev mode accepts it. */
export const DEV_TOKEN_PREFIX = "dev:";
