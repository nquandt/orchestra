/**
 * The settings of orchestra-control. All come from variables, so the same image runs in each tenant; no id of a tenant
 * or an app registration is in the repository (the deploy profile has them).
 *
 * - PORT: the HTTP port (default 8090).
 * - ORCHESTRA_PRODUCTION: "1" in a deploy (the image sets it). Then the dev sign-in and a memory database are refused.
 * - ORCHESTRA_DEV_AUTH: "1" turns on the dev sign-in (token "dev:<user id>"). Local tests only.
 * - Entra (when ORCHESTRA_DEV_AUTH is not set):
 *   - ORCHESTRA_ENTRA_TENANT_ID, ORCHESTRA_ENTRA_CLIENT_ID: the `Orchestra` app registration (the API audience).
 *   - ORCHESTRA_ENTRA_SCOPE: the scope that a token must have (default "user_impersonation", the scope of the registration).
 *   - ORCHESTRA_WEB_CLIENT_ID: the client of the web sign-in (default: the API client ID, as a SPA registration).
 *   - ORCHESTRA_ALLOWED_USERS: required non-empty JSON array of admitted Entra object IDs.
 * - Database, a SQLite file by default: ORCHESTRA_DB is its path (default ":memory:", for local tests only).
 *   - ORCHESTRA_REPLICA_ACCOUNT (a deploy): the storage account that holds the copy of the file.
 *     With it, the service uses the handoff library (@orchestra/handoff), as sand's control plane does: Litestream sends the
 *     file to Blob Storage, and a blob lease selects the one writer, also while two revisions run during a deploy.
 *     ORCHESTRA_DB must then be a file on a disk that only this copy of the service has. ORCHESTRA_REPLICA_CONTAINER
 *     (default "sqlite"), ORCHESTRA_REPLICA_PATH (default "orchestra"), ORCHESTRA_REPLICA_SYNC_INTERVAL (Litestream's
 *     default when not set), and LITESTREAM_REPLICA_URL "abs://<account>@<container>/<path>" for the readers.
 *     ORCHESTRA_REPLICA_ENDPOINT and LITESTREAM_AZURE_ACCOUNT_KEY: for the Azurite emulator only.
 *     ORCHESTRA_DB_ACCEPT_BEHIND: the operator escape for one start. A copy does not become the writer when the restored
 *     file is behind the handover record; the log gives the number. This variable with that number accepts the older
 *     copy one time (docs/architecture.md, "The handover record"). Remove it after the start. A value that is not a
 *     positive integer stops the start.
 * - ORCHESTRA_DB_URL (http(s)://host/<db>/) selects the remote SQLite database over Hrana (sqliteless) instead of the
 *   file and replica. ORCHESTRA_DB_TOKEN is its bearer token; required for a production remote store, optional for an
 *   open local server.
 * - The archive of dropped tables (archive.ts): with a replica, the container ORCHESTRA_ARCHIVE_CONTAINER (default
 *   "archive") of the same storage account; with a local SQLite file and no replica, the folder ORCHESTRA_ARCHIVE_DIR
 *   (default "archive" next to the file). A memory database has none (unless ORCHESTRA_ARCHIVE_DIR).
 * - ORCHESTRA_DB_HOST, ORCHESTRA_DB_PORT, ORCHESTRA_DB_USER, ORCHESTRA_DB_PASSWORD, ORCHESTRA_DB_NAME: removed with the
 *   PostgreSQL store. The service refuses to start if one of them is set, so that a PostgreSQL deployment does not
 *   start on an empty SQLite file.
 * - ORCHESTRA_WEB_DIR: the folder of the built web app, served under /app/ (default apps/orchestra-web/dist when it exists).
 * - Agent tools through the Sand relay (`POST /sand-relay/mcp`); off (404) unless both of the first two are set:
 *   - ORCHESTRA_SAND_RELAY_AUDIENCE: the audience of Sand's relay token (the app ID or api:// URI of the registration
 *     that has the app role Orchestra.SandRelay).
 *   - ORCHESTRA_SAND_RELAY_CALLER: the application (client) ID of Sand's managed identity (appid/azp of the token).
 *   - ORCHESTRA_SAND_RELAY_TENANT_ID: the tenant of the token (default ORCHESTRA_ENTRA_TENANT_ID; required with the dev
 *     sign-in).
 * - Wake pings (wake.ts): `GET <ORCHESTRA_SAND_URL>/healthz` at start and while people use Orchestra or a run is live.
 *   ORCHESTRA_WAKE=off turns them off. ORCHESTRA_WAKE_INTERVAL_SECONDS (240), ORCHESTRA_WAKE_IDLE_SECONDS (600),
 *   ORCHESTRA_WAKE_TIMEOUT_SECONDS (60), ORCHESTRA_WAKE_RUN_SECONDS (1800).
 * - The team agents of projects (project-agents.ts, docs/design/project-agents.md); off unless both are set:
 *   - ORCHESTRA_AGENTPLANE_URL: the base URL of Agent Plane (0.17.0 or later).
 *   - ORCHESTRA_AGENTPLANE_SCOPE: the scope of Orchestra's app-only token for Agent Plane (`api://<app ID>/.default`).
 *     Orchestra's identity needs the app role AgentPlane.Invoke, and Agent Plane must name it as Orchestra
 *     (AGENTPLANE_ORCHESTRA_APP_ID). The token comes from the same credential as the Sand token.
 */
import { parseObjectIds, type EntraSettings } from "@orchestra/entra";
import { dirname, join } from "node:path";
import type { SandRelaySettings } from "./auth.ts";
import { wakeSettings, type WakeSettings } from "./wake.ts";

export interface DbSettings {
  path: string;
  replica: ReplicaSettings | null;
  /** A remote database over Hrana (db-libsql.ts) instead of the file; null: the file. */
  remote?: { url: string; authToken?: string } | null;
}

/** The variables of the removed PostgreSQL store. A service with one of them set refuses to start. */
export const POSTGRES_VARIABLES = ["ORCHESTRA_DB_HOST", "ORCHESTRA_DB_PORT", "ORCHESTRA_DB_USER", "ORCHESTRA_DB_PASSWORD", "ORCHESTRA_DB_NAME"];
export const POSTGRES_UNSUPPORTED = "PostgreSQL is no longer supported; Orchestra uses SQLite with Litestream.";

/** The copy of the SQLite file in Blob Storage (the options of @orchestra/handoff's AzureReplicaOptions). */
export interface ReplicaSettings {
  account: string;
  container: string;
  path: string;
  syncInterval?: string;
  endpoint?: string;
  /** ORCHESTRA_DB_ACCEPT_BEHIND: the handover record to accept for one start (the option `acceptBehind` of the handoff). */
  acceptBehind?: number;
}

/** Where the export-then-drop step writes the rows (archive.ts). */
export type ArchiveSettings =
  | { kind: "blob"; account: string; container: string; endpoint?: string }
  | { kind: "folder"; path: string };

export interface SandSettings {
  url: string | null;
  scope: string | null;
  userScope: string | null;
  webUrl: string | null;
  backend: string;
  harness: string;
  tenantId: string | null;
  clientId: string | null;
  clientSecret: string | null;
  managedIdentityClientId: string | null;
}

export interface Settings {
  port: number;
  production: boolean;
  auth:
    | { mode: "dev" }
    | { mode: "entra"; entra: EntraSettings; webClientId: string; allowedUsers: ReadonlySet<string> };
  db: DbSettings;
  webDir: string | null;
  sand: SandSettings;
  /** The Sand relay sign-in, or null when the agent tool endpoint is off. */
  relay: SandRelaySettings | null;
  /** The archive of dropped tables, or null for none. */
  archive: ArchiveSettings | null;
  /** The wake pings, or null for none. */
  wake: WakeSettings | null;
  /** Agent Plane, for the team agents of projects; null when off. */
  agentPlane?: { url: string; scope: string } | null;
}

export class ConfigError extends Error {}

const flag = (value: string | undefined) => value === "1" || value === "true";

export function parseSettings(env: Record<string, string | undefined>, defaults: { webDir?: string | null } = {}): Settings {
  const production = flag(env.ORCHESTRA_PRODUCTION);
  const dev = flag(env.ORCHESTRA_DEV_AUTH);
  if (dev && production) throw new ConfigError("ORCHESTRA_DEV_AUTH is refused when ORCHESTRA_PRODUCTION is set");

  let auth: Settings["auth"];
  if (dev) {
    auth = { mode: "dev" };
  } else {
    const tenantId = env.ORCHESTRA_ENTRA_TENANT_ID;
    const clientId = env.ORCHESTRA_ENTRA_CLIENT_ID;
    if (!tenantId || !clientId) {
      throw new ConfigError("give ORCHESTRA_ENTRA_TENANT_ID and ORCHESTRA_ENTRA_CLIENT_ID (or ORCHESTRA_DEV_AUTH=1 for a local test)");
    }
    let allowedUsers: ReadonlySet<string>;
    try {
      allowedUsers = parseObjectIds(env.ORCHESTRA_ALLOWED_USERS, "ORCHESTRA_ALLOWED_USERS");
    } catch (error) {
      throw new ConfigError((error as Error).message);
    }
    auth = {
      mode: "entra",
      entra: { tenantId, clientId, scope: env.ORCHESTRA_ENTRA_SCOPE || "user_impersonation" },
      webClientId: env.ORCHESTRA_WEB_CLIENT_ID || clientId,
      allowedUsers,
    };
  }

  const postgres = POSTGRES_VARIABLES.filter((name) => env[name]);
  if (postgres.length > 0) {
    throw new ConfigError(`${POSTGRES_UNSUPPORTED} Unset ${postgres.join(", ")}; there is no migration tool (CHANGELOG.md, "Remove: the PostgreSQL store").`);
  }
  const path = env.ORCHESTRA_DB || ":memory:";
  // ORCHESTRA_DB_URL and ORCHESTRA_DB_TOKEN select the remote store (db-libsql.ts).
  const remoteUrl = env.ORCHESTRA_DB_URL?.trim() || null;
  if (remoteUrl) {
    if (env.ORCHESTRA_DB || env.ORCHESTRA_REPLICA_ACCOUNT) throw new ConfigError("ORCHESTRA_DB_URL replaces ORCHESTRA_DB and ORCHESTRA_REPLICA_ACCOUNT: unset them");
    let parsed: URL;
    try {
      parsed = new URL(remoteUrl);
    } catch {
      throw new ConfigError("ORCHESTRA_DB_URL must be an HTTP(S) URL");
    }
    if (!(parsed.protocol === "https:" || parsed.protocol === "http:") || parsed.username || parsed.password) throw new ConfigError("ORCHESTRA_DB_URL must be an HTTP(S) URL without credentials");
    const authToken = env.ORCHESTRA_DB_TOKEN?.trim();
    if (production && !authToken) throw new ConfigError("a production service needs ORCHESTRA_DB_TOKEN with ORCHESTRA_DB_URL");
  } else if (production && path === ":memory:") throw new ConfigError("a production service needs a database: give ORCHESTRA_DB");
  let replica: ReplicaSettings | null = null;
  if (env.ORCHESTRA_REPLICA_ACCOUNT) {
    if (path === ":memory:") throw new ConfigError("ORCHESTRA_REPLICA_ACCOUNT needs ORCHESTRA_DB, the path of the local file");
    replica = {
      account: env.ORCHESTRA_REPLICA_ACCOUNT,
      container: env.ORCHESTRA_REPLICA_CONTAINER || "sqlite",
      path: env.ORCHESTRA_REPLICA_PATH || "orchestra",
      ...(env.ORCHESTRA_REPLICA_SYNC_INTERVAL ? { syncInterval: env.ORCHESTRA_REPLICA_SYNC_INTERVAL } : {}),
      ...(env.ORCHESTRA_REPLICA_ENDPOINT ? { endpoint: env.ORCHESTRA_REPLICA_ENDPOINT } : {}),
    };
    const behind = env.ORCHESTRA_DB_ACCEPT_BEHIND;
    if (behind !== undefined && behind !== "") {
      const epoch = Number(behind);
      if (!/^[0-9]+$/.test(behind) || !Number.isSafeInteger(epoch) || epoch < 1) {
        throw new ConfigError(`ORCHESTRA_DB_ACCEPT_BEHIND must be the number of the handover record in the log, not "${behind}"`);
      }
      replica.acceptBehind = epoch;
    }
  }
  const db: DbSettings = remoteUrl
    ? { path, replica, remote: { url: remoteUrl, ...(env.ORCHESTRA_DB_TOKEN?.trim() ? { authToken: env.ORCHESTRA_DB_TOKEN.trim() } : {}) } }
    : { path, replica };

  const port = Number(env.PORT || 8090);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) throw new ConfigError("PORT is not a port number");
  const sandUrl = env.ORCHESTRA_SAND_URL?.trim() || null;
  const sandScope = env.ORCHESTRA_SAND_SCOPE?.trim() || null;
  const sandUserScope = env.ORCHESTRA_SAND_USER_SCOPE?.trim() || null;
  const sandWebUrl = (env.ORCHESTRA_SAND_WEB_URL?.trim() || sandUrl)?.replace(/\/+$/, "") ?? null;
  for (const [name, value] of [["ORCHESTRA_SAND_URL", sandUrl], ["ORCHESTRA_SAND_WEB_URL", sandWebUrl]] as const) {
    if (!value) continue;
    try {
      const parsed = new URL(value);
      if (!(parsed.protocol === "https:" || parsed.protocol === "http:") || parsed.username || parsed.password || parsed.search || parsed.hash) throw new Error();
    } catch {
      throw new ConfigError(`${name} must be an HTTP(S) URL without credentials, query, or fragment`);
    }
  }
  if (sandUrl && !sandScope) throw new ConfigError("ORCHESTRA_SAND_SCOPE is required when ORCHESTRA_SAND_URL is set");
  const sandClientSecret = env.ORCHESTRA_SAND_CLIENT_SECRET || null;
  const sandTenantId = env.ORCHESTRA_SAND_TENANT_ID || null;
  const sandClientId = env.ORCHESTRA_SAND_CLIENT_ID || null;
  if (sandClientSecret && (!sandTenantId || !sandClientId)) {
    throw new ConfigError("ORCHESTRA_SAND_TENANT_ID and ORCHESTRA_SAND_CLIENT_ID are required with ORCHESTRA_SAND_CLIENT_SECRET");
  }
  const sand: SandSettings = {
    url: sandUrl,
    scope: sandScope,
    userScope: sandUserScope,
    webUrl: sandWebUrl,
    backend: env.ORCHESTRA_SAND_BACKEND || "azure",
    harness: env.ORCHESTRA_SAND_HARNESS || "omp",
    tenantId: sandTenantId,
    clientId: sandClientId,
    clientSecret: sandClientSecret,
    managedIdentityClientId: env.ORCHESTRA_SAND_MANAGED_IDENTITY_CLIENT_ID || null,
  };
  const relayAudience = env.ORCHESTRA_SAND_RELAY_AUDIENCE?.trim() || null;
  const relayCaller = env.ORCHESTRA_SAND_RELAY_CALLER?.trim() || null;
  let relay: SandRelaySettings | null = null;
  if (relayAudience || relayCaller) {
    if (!relayAudience || !relayCaller) throw new ConfigError("give both ORCHESTRA_SAND_RELAY_AUDIENCE and ORCHESTRA_SAND_RELAY_CALLER, or neither");
    const relayTenant = env.ORCHESTRA_SAND_RELAY_TENANT_ID?.trim() || (auth.mode === "entra" ? auth.entra.tenantId : null);
    if (!relayTenant) throw new ConfigError("ORCHESTRA_SAND_RELAY_TENANT_ID is required with the dev sign-in");
    relay = { tenantId: relayTenant, audience: relayAudience, callerAppId: relayCaller };
  }
  let archive: ArchiveSettings | null = null;
  const archiveDir = env.ORCHESTRA_ARCHIVE_DIR?.trim();
  if (archiveDir) archive = { kind: "folder", path: archiveDir };
  else if (db.replica) {
    archive = {
      kind: "blob",
      account: db.replica.account,
      container: env.ORCHESTRA_ARCHIVE_CONTAINER?.trim() || "archive",
      ...(db.replica.endpoint ? { endpoint: db.replica.endpoint } : {}),
    };
  } else if (db.path !== ":memory:") archive = { kind: "folder", path: join(dirname(db.path), "archive") };
  const wake = wakeSettings(env);
  if (typeof wake === "string") throw new ConfigError(wake);
  const agentPlaneUrl = env.ORCHESTRA_AGENTPLANE_URL?.trim().replace(/\/+$/, "") || null;
  const agentPlaneScope = env.ORCHESTRA_AGENTPLANE_SCOPE?.trim() || null;
  if (!!agentPlaneUrl !== !!agentPlaneScope) throw new ConfigError("ORCHESTRA_AGENTPLANE_URL and ORCHESTRA_AGENTPLANE_SCOPE go together");
  if (agentPlaneUrl && !/^https?:\/\//.test(agentPlaneUrl)) throw new ConfigError("ORCHESTRA_AGENTPLANE_URL must be an http(s) URL");
  const agentPlane = agentPlaneUrl && agentPlaneScope ? { url: agentPlaneUrl, scope: agentPlaneScope } : null;
  return { port, production, auth, db, webDir: env.ORCHESTRA_WEB_DIR || defaults.webDir || null, sand, relay, archive, wake, agentPlane };
}
