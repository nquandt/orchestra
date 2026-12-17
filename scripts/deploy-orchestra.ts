#!/usr/bin/env bun
/**
 * Deploy orchestra-control (and its web app under /app/) to Azure (docs/architecture.md). The release workflow
 * (.github/workflows/release.yml) runs it for a tag v<version>; a person can run it too.
 *
 *   bun scripts/deploy-orchestra.ts --config /path/outside/repo/orchestra-personal.json
 *   bun scripts/deploy-orchestra.ts --config <profile> --dry-run      # print the plan, call nothing
 *   bun scripts/deploy-orchestra.ts --config <profile> --image-tag v5.0.0 --skip-entra --build none   # as the release workflow
 *
 * The profile style of scripts/deploy-control.ts: defaults < profile < flags. A profile has identifiers and paths,
 * never a credential; an unknown field is refused. The profile is outside the repository: the repository has no id of
 * a tenant or an app registration.
 *
 * The store, as sand's control plane (scripts/deploy-control.ts): a SQLite file in the service container that Litestream
 * keeps in Blob Storage, and a service that sleeps when there are no requests (min replicas 0). During a deploy, the old
 * and the new revision run together. A blob lease selects the one writer (@orchestra/handoff): the old revision syncs
 * and releases the lease, then the new revision restores the file and writes. SQLite is the only store: the PostgreSQL
 * store is removed, and `--store postgres`, `store: "postgres"`, `--db-sku` and `dbSku` stop the deploy (POSTGRES_REMOVED).
 *
 * The other store, sqliteless (docs/guide.md, "The two stores"): the profile field `store: { "url": "https://<host>/<db>/" }`.
 * The token of the database is never in the profile: the deploy reads it from the variable ORCHESTRA_DB_TOKEN and gives
 * it to the app as a secret. With it, the app gets ORCHESTRA_DB_URL and ORCHESTRA_DB_TOKEN and none of the file store:
 * no ORCHESTRA_DB, no replica or Litestream variables, no archive container, no disk. Step 3 is skipped: the storage
 * account of the file store is not changed and not deleted (a rollback to the file store uses it again).
 *
 * Orchestra deploys alone (platform ADR 0008): every resource is in its own resource group (rg-orchestra). The image
 * is in the GitHub Container Registry (ghcr.io/nquandt/orchestra-control, public: the app pulls it with no credential).
 * Orchestra uses Sand only through Sand's public API (the profile field "sand").
 *
 * Plain Azure CLI steps, each safe to run again.
 * 1. Entra: the EXISTING `Orchestra` app registration (entraApiClientId). The script never makes a registration. It
 *    checks that the registration exposes the scope (default "user_impersonation") and the identifier api://<client ID>.
 * 2. The base resources: the resource group, a user-assigned identity, a Log Analytics workspace and a Container Apps
 *    environment.
 * 3. The store (the file store only): a storage account (no shared keys, no public blobs), the container "sqlite",
 *    the container "archive" (the rows of dropped tables, services/orchestra-control/src/archive.ts), and the role
 *    "Storage Blob Data Contributor" of the identity on the account. No secret exists.
 * 4. The image ghcr.io/nquandt/orchestra-control:<tag>. The release workflow builds and pushes it first
 *    (Docker buildx on the GitHub-hosted runner) and runs the deploy with --build none. A tag in GHCR is used as it is.
 *    A tag that is not there (or no --image-tag: the git short SHA) is built on this machine with
 *    `docker buildx build --push` (linux/amd64, images/orchestra/Dockerfile, as the release workflow) after
 *    `docker login ghcr.io`; without Docker buildx the deploy stops and names the release workflow. --build none never
 *    builds: a missing image is an error.
 * 5. The container app, from a spec file (appSpec): the image, the variables of
 *    services/orchestra-control/src/config.ts, the disk for the SQLite file (none with sqliteless), the probes, the
 *    scale (max 1 replica).
 * 6. Entra again: the SPA redirect address https://<app address>/app/ is added to the web client (additive only).
 * 7. A check of GET /healthz.
 *
 * --skip-entra skips steps 1 and 6 (the release workflow: its deploy app has roles only in the resource group and no
 * Entra permission; the redirect address does not change between deploys). The role assignments of steps 2 and 3 need
 * Owner (or a role administrator); without that right an existing assignment is kept and a missing one is reported.
 *
 * Secrets: no secret is on a command line, in the output or in the profile. The secrets of the app (the token of the
 * sqliteless database, the platform status key) come from the environment of the deploy and go to Azure in the spec
 * file. The output of each az call is captured, not shown.
 *
 * It needs the Azure CLI with a sign-in that can change the resource group and the web client registration.
 */
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";

const OPTIONS = {
  config: { type: "string" },
  subscription: { type: "string" },
  "resource-group": { type: "string" },
  location: { type: "string", default: "eastus2" },
  prefix: { type: "string", default: "orchestra" },
  "app-name": { type: "string", default: "orchestra-control" },
  "entra-api-client-id": { type: "string" },
  "entra-scope": { type: "string", default: "user_impersonation" },
  "web-client-id": { type: "string" },
  "allowed-users": { type: "string" },
  sand: { type: "string" },
  store: { type: "string", default: "sqlite" },
  "sync-interval": { type: "string", default: "1s" },
  "min-replicas": { type: "string", default: "0" },
  "image-tag": { type: "string" },
  build: { type: "string", default: "local" },
  "skip-entra": { type: "boolean", default: false },
  "dry-run": { type: "boolean", default: false },
} as const;

/** The profile fields and their flags. */
const FIELDS = {
  subscription: "subscription", resourceGroup: "resource-group", location: "location",
  prefix: "prefix", appName: "app-name", entraApiClientId: "entra-api-client-id", entraScope: "entra-scope",
  webClientId: "web-client-id", allowedUsers: "allowed-users", sand: "sand", store: "store", syncInterval: "sync-interval",
  minReplicas: "min-replicas",
  imageTag: "image-tag",
} as const;

/**
 * The text of a profile or a flag with the removed PostgreSQL store (`store: "postgres"`, `--store postgres`, `dbSku`,
 * `--db-sku`). The deploy stops; it does not ignore them.
 */
export const POSTGRES_REMOVED =
  "PostgreSQL is no longer supported; Orchestra uses SQLite with Litestream. Remove the store option (or set it to " +
  "sqlite) and dbSku (--db-sku). There is no migration tool for the data of a PostgreSQL deployment: read the entry " +
  '"Remove: the PostgreSQL store" of CHANGELOG.md before a deploy';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NAME = /^[a-z][a-z0-9-]{1,30}[a-z0-9]$/;
const SCOPE_NAME = /^[A-Za-z][A-Za-z0-9_.-]*$/;

export interface OrchestraSandConnection {
  url: string;
  scope: string;
  userScope: string;
  webUrl?: string;
  /** The agent tools through Sand's relay: the audience of Sand's relay token (a client ID or api://<client ID>). */
  relayAudience?: string;
  /** The application (client) ID of Sand's managed identity, the caller of the relay. */
  relayCaller?: string;
}

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function httpsUrl(value: unknown, field: string): string {
  if (typeof value !== "string") throw new Error(`sand.${field} must be an HTTPS URL`);
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || !url.hostname || url.username || url.password || url.search || url.hash) throw new Error();
  } catch {
    throw new Error(`sand.${field} must be an HTTPS URL without credentials, query, or fragment`);
  }
  return value;
}

function resourceUri(value: string, field: string): string {
  if (!/^api:\/\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)) {
    throw new Error(`sand.${field} must use the Sand API app URI api://<client ID>`);
  }
  return value;
}

function parseSand(value: unknown): OrchestraSandConnection {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("sand must be an object with url, scope, and userScope");
  const raw = value as Record<string, unknown>;
  for (const key of Object.keys(raw)) if (!["url", "scope", "userScope", "webUrl", "relayAudience", "relayCaller"].includes(key)) throw new Error(`sand has an unknown field "${key}"`);
  const url = httpsUrl(raw.url, "url");
  const scope = raw.scope;
  const userScope = raw.userScope;
  if (typeof scope !== "string" || !scope.endsWith("/.default")) throw new Error('sand.scope must be a full Sand API scope ending in "/.default"');
  const api = resourceUri(scope.slice(0, -"/.default".length), "scope");
  if (typeof userScope !== "string") throw new Error("sand.userScope must be a full delegated Sand API scope");
  const split = userScope.lastIndexOf("/");
  if (split < 0 || !SCOPE_NAME.test(userScope.slice(split + 1)) || resourceUri(userScope.slice(0, split), "userScope") !== api) {
    throw new Error("sand.userScope must name a delegated scope on the same Sand API as sand.scope");
  }
  if ((raw.relayAudience === undefined) !== (raw.relayCaller === undefined)) {
    throw new Error("give both sand.relayAudience and sand.relayCaller, or neither");
  }
  if (raw.relayAudience !== undefined) {
    const audience = raw.relayAudience;
    if (typeof audience !== "string" || !GUID.test(audience.replace(/^api:\/\//, ""))) {
      throw new Error("sand.relayAudience must be a client ID or api://<client ID>");
    }
    if (typeof raw.relayCaller !== "string" || !GUID.test(raw.relayCaller)) {
      throw new Error("sand.relayCaller must be the client ID of Sand's managed identity");
    }
  }
  return {
    url,
    scope,
    userScope,
    ...(raw.webUrl === undefined ? {} : { webUrl: httpsUrl(raw.webUrl, "webUrl") }),
    ...(raw.relayAudience === undefined ? {} : { relayAudience: raw.relayAudience as string, relayCaller: raw.relayCaller as string }),
  };
}

/** The team agents of projects (profile field `agentPlane`, no flag): the URL of Agent Plane and the scope of its API. */
export interface OrchestraAgentPlaneConnection {
  url: string;
  scope: string;
}

function parseAgentPlane(value: unknown): OrchestraAgentPlaneConnection {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("agentPlane must be an object with url and scope");
  const raw = value as Record<string, unknown>;
  for (const key of Object.keys(raw)) if (key !== "url" && key !== "scope") throw new Error(`agentPlane has an unknown field "${key}"`);
  let url: URL;
  try {
    if (typeof raw.url !== "string") throw new Error();
    url = new URL(raw.url);
  } catch {
    throw new Error("agentPlane.url must be an HTTPS URL");
  }
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) {
    throw new Error("agentPlane.url must be an HTTPS URL without credentials, query, or fragment");
  }
  const scope = raw.scope;
  if (typeof scope !== "string" || !/^api:\/\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/\.default$/i.test(scope)) {
    throw new Error("agentPlane.scope must be api://<Agent Plane client ID>/.default");
  }
  return { url: raw.url as string, scope };
}

/** The URL of a sqliteless database: HTTPS, no credentials, query or fragment, a path that ends with "/". */
function parseStore(value: unknown): string {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error('store must be "sqlite" or an object { "url": "https://<host>/<db>/" }');
  const raw = value as Record<string, unknown>;
  for (const key of Object.keys(raw)) {
    if (key === "token" || key === "authToken") throw new Error(`store.${key} is refused: the token is not in the profile; give it in the environment variable ORCHESTRA_DB_TOKEN`);
    if (key !== "url") throw new Error(`store has an unknown field "${key}"`);
  }
  const text = raw.url;
  let url: URL;
  try {
    if (typeof text !== "string") throw new Error();
    url = new URL(text);
  } catch {
    throw new Error('store.url must be the HTTPS URL of the sqliteless database, for example "https://<host>/orchestra/"');
  }
  if (url.protocol !== "https:" || !url.hostname || url.username || url.password || url.search || url.hash) {
    throw new Error("store.url must be an HTTPS URL without credentials, query, or fragment");
  }
  if (url.pathname === "/" || !url.pathname.endsWith("/")) throw new Error('store.url must name the database with a path that ends with "/", for example "https://<host>/orchestra/"');
  return text as string;
}

export interface OrchestraDeployment {
  subscription: string;
  resourceGroup: string;
  location: string;
  prefix: string;
  appName: string;
  entraApiClientId: string;
  entraScope: string;
  webClientId: string;
  allowedUsers: string[];
  /** "sqlite": the file with Litestream (the default); "sqliteless": the database at storeUrl. */
  store: "sqlite" | "sqliteless";
  /** The sqliteless database (profile field store.url); only with store "sqliteless". */
  storeUrl?: string;
  syncInterval: string;
  minReplicas: number;
  imageTag: string | null;
  build: BuildMode;
  skipEntra: boolean;
  dryRun: boolean;
  sand?: OrchestraSandConnection;
  agentPlane?: OrchestraAgentPlaneConnection;
}

/**
 * How a missing image is made: "local" builds it on this machine with Docker buildx and pushes it; "none" never builds
 * (the release workflow: it pushed the image before the deploy). Never az acr build (an ACR Task, billed).
 */
export type BuildMode = "local" | "none";

/** The Dockerfile of orchestra-control, as in .github/workflows/release.yml. */
export const IMAGE_DOCKERFILE = "images/orchestra/Dockerfile";
/** The platform of the container app, as in .github/workflows/release.yml. */
export const IMAGE_PLATFORM = "linux/amd64";

/** The image repository in the GitHub Container Registry (public). The same as the release workflow's tags. */
export const IMAGE_REPOSITORY = "ghcr.io/nquandt/orchestra-control";

/** The full name of the image orchestra-control:<tag> in GHCR. */
export function imageName(tag: string): string {
  return `${IMAGE_REPOSITORY}:${tag}`;
}

/**
 * True when GHCR has the tag. The image is public, so an anonymous token reads it; a private image answers no token
 * and counts as missing (the deploy then stops with the message of imagePlan).
 */
export async function imageInGhcr(tag: string): Promise<boolean> {
  const repository = IMAGE_REPOSITORY.slice("ghcr.io/".length);
  const token = await fetch(`https://ghcr.io/token?scope=repository:${repository}:pull`).then(
    (response) => (response.ok ? (response.json() as Promise<{ token?: string }>) : null),
    () => null,
  );
  if (!token?.token) return false;
  return fetch(`https://ghcr.io/v2/${repository}/manifests/${tag}`, {
    method: "HEAD",
    headers: { Authorization: `Bearer ${token.token}`, Accept: "application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.v2+json, application/vnd.oci.image.index.v1+json" },
  }).then((response) => response.status === 200, () => false);
}

/**
 * The local build and push, as the release workflow's build-push-action: the repository root as context, the same
 * Dockerfile, platform and tag, no provenance and no SBOM. The arguments of docker, run in the repository root.
 */
export function buildxArgs(tag: string): string[] {
  return [
    "buildx", "build", "--platform", IMAGE_PLATFORM, "--file", IMAGE_DOCKERFILE, "--tag", imageName(tag),
    "--provenance=false", "--sbom=false", "--push", ".",
  ];
}

/** The release workflow run that builds and deploys a tag; for a tag that is not a version tag, a placeholder. */
export function releaseWorkflowCommand(tag: string): string {
  const version = /^v\d+\.\d+\.\d+/.test(tag) ? tag : "v<version>";
  return `gh workflow run release.yml --ref ${version} -f tag=${version}`;
}

export type ImagePlan =
  | { kind: "present" }
  | { kind: "build"; build: string[] }
  | { kind: "error"; message: string };

/**
 * What the deploy does for the image: use it (in GHCR), build it here with Docker buildx and push it, or stop with a
 * message. No path runs az acr build (an ACR Task, billed).
 */
export function imagePlan(input: { tag: string; mode: BuildMode; present: boolean; buildx: boolean }): ImagePlan {
  if (input.present) return { kind: "present" };
  const name = imageName(input.tag);
  const workflow = releaseWorkflowCommand(input.tag);
  if (input.mode === "none") {
    return {
      kind: "error",
      message: `${name} is not in GHCR (or it is private), and --build none builds nothing. Run the release workflow ` +
        `(${workflow}), or run docker login ghcr.io and deploy with --build local to build it here with Docker buildx.`,
    };
  }
  if (!input.buildx) {
    return {
      kind: "error",
      message: `${name} is not in GHCR, and Docker buildx is not available here to build it ` +
        `(docker buildx version failed). Run the release workflow (${workflow}), which builds it on a GitHub-hosted ` +
        `runner, or install Docker (with buildx), run docker login ghcr.io and deploy again. The deploy never builds with az acr build.`,
    };
  }
  return { kind: "build", build: buildxArgs(input.tag) };
}

/** Reads the profile (JSON text) and the flags. Throws an Error with a message for the person. No Azure call. */
export function parseDeployment(argv: string[], profileText?: string): OrchestraDeployment {
  if (argv.some((arg) => arg === "--db-sku" || arg.startsWith("--db-sku="))) throw new Error(`the flag --db-sku is removed: ${POSTGRES_REMOVED}`);
  const { values: flags } = parseArgs({ args: argv, options: OPTIONS, strict: true, allowPositionals: false });
  const explicit = new Set(argv.filter((a) => a.startsWith("--")).map((a) => a.slice(2).split("=")[0]));
  const merged: Record<string, string | boolean | undefined> = { ...flags };
  let storeUrl: string | undefined;
  let agentPlane: OrchestraAgentPlaneConnection | undefined;
  if (profileText !== undefined) {
    const profile = JSON.parse(profileText) as Record<string, unknown>;
    if (typeof profile !== "object" || profile === null || Array.isArray(profile)) throw new Error("the profile must be a JSON object");
    for (const [key, value] of Object.entries(profile)) {
      // The image is in GHCR now (no registry of Azure): a profile that still has the old field is accepted, and it is ignored.
      if (key === "registry") continue;
      if (key === "dbSku") throw new Error(`the profile field dbSku is removed: ${POSTGRES_REMOVED}`);
      if (key === "agentPlane") {
        agentPlane = parseAgentPlane(value);
        continue;
      }
      const flag = (FIELDS as Record<string, string>)[key];
      if (!flag) throw new Error(`the profile has an unknown field "${key}"`);
      if (explicit.has(flag)) continue;
      if (key === "store" && typeof value === "object") {
        storeUrl = parseStore(value);
        merged[flag] = "sqliteless";
        continue;
      }
      merged[flag] = key === "sand" ? JSON.stringify(parseSand(value)) : key === "allowedUsers" ? JSON.stringify(value) : String(value);
    }
  }
  let sand: OrchestraSandConnection | undefined;
  if (typeof merged.sand === "string" && merged.sand) {
    try {
      sand = parseSand(JSON.parse(merged.sand));
    } catch (error) {
      if (error instanceof SyntaxError) throw new Error("sand must be valid JSON");
      throw error;
    }
  }
  const need = (flag: string): string => {
    const value = merged[flag];
    if (typeof value !== "string" || !value) throw new Error(`give --${flag} (or its profile field)`);
    return value;
  };
  const entraApiClientId = need("entra-api-client-id");
  if (!UUID.test(entraApiClientId)) throw new Error("entraApiClientId must be the client ID (a UUID) of the Orchestra app registration");
  const webClientId = typeof merged["web-client-id"] === "string" && merged["web-client-id"] ? merged["web-client-id"] : entraApiClientId;
  if (!UUID.test(webClientId)) throw new Error("webClientId must be a client ID (a UUID)");
  let users: unknown;
  try {
    users = JSON.parse(need("allowed-users"));
  } catch {
    throw new Error("allowedUsers must be a JSON array of Entra object IDs");
  }
  if (!Array.isArray(users) || users.length === 0 || users.some((u) => typeof u !== "string" || !UUID.test(u))) {
    throw new Error("allowedUsers must be a nonempty JSON array of Entra object IDs");
  }
  const prefix = need("prefix");
  const appName = need("app-name");
  for (const [field, value] of [["prefix", prefix], ["appName", appName]] as const) {
    if (!NAME.test(value)) throw new Error(`${field} must have 3 to 32 lower-case letters, digits or "-"`);
  }
  const store = need("store");
  if (store === "postgres") throw new Error(POSTGRES_REMOVED);
  if (store !== "sqlite" && !(store === "sqliteless" && storeUrl)) {
    throw new Error('store must be sqlite (the file store), or in the profile an object { "url": "https://<host>/<db>/" } (sqliteless)');
  }
  // One replica at most (the blob lease, and the one-writer mutex of the store in db.ts): min 0 (sleep) or 1.
  const minReplicas = Number(need("min-replicas"));
  if (minReplicas !== 0 && minReplicas !== 1) throw new Error("minReplicas must be 0 or 1");
  const syncInterval = need("sync-interval");
  if (!/^\d+(ms|s|m)$/.test(syncInterval)) throw new Error('syncInterval must be a time such as "1s" or "60s"');
  const scope = need("entra-scope");
  if (!/^[A-Za-z0-9_.-]+$/.test(scope)) throw new Error("entraScope must be the name of a scope, for example user_impersonation");
  const build = need("build");
  if (build !== "local" && build !== "none") throw new Error("--build must be local (build a missing image with Docker buildx) or none");
  const subscription = need("subscription");
  const resourceGroup = need("resource-group");
  return {
    subscription,
    resourceGroup,
    location: need("location"),
    prefix,
    appName,
    entraApiClientId: entraApiClientId.toLowerCase(),
    entraScope: scope,
    webClientId: webClientId.toLowerCase(),
    allowedUsers: [...new Set((users as string[]).map((u) => u.toLowerCase()))],
    store: storeUrl ? "sqliteless" : "sqlite",
    ...(storeUrl ? { storeUrl } : {}),
    syncInterval,
    minReplicas,
    imageTag: typeof merged["image-tag"] === "string" && merged["image-tag"] ? merged["image-tag"] : null,
    build,
    skipEntra: merged["skip-entra"] === true,
    dryRun: merged["dry-run"] === true,
    ...(sand ? { sand } : {}),
    ...(agentPlane ? { agentPlane } : {}),
  };
}

/**
 * The names of the Azure resources. The storage account name is global: it has a short hash of the subscription and the
 * resource group. The others come from the prefix.
 */
export function resourceNames(d: Pick<OrchestraDeployment, "prefix" | "subscription" | "resourceGroup">) {
  const unique = createHash("sha256").update(`${d.subscription}/${d.resourceGroup}`.toLowerCase()).digest("hex").slice(0, 8);
  return {
    identity: `${d.prefix}-id`,
    logs: `${d.prefix}-logs`,
    environment: `${d.prefix}-env`,
    /** The copy of the SQLite file and the lease blob. 3 to 24 lower-case letters and digits. */
    storage: `${d.prefix.replace(/-/g, "").slice(0, 14)}st${unique}`,
    replicaContainer: "sqlite",
    /** The rows of the tables that a version drops (archive.ts), one blob for each table and version. */
    archiveContainer: "archive",
    replicaPath: "orchestra",
  };
}

/** The local SQLite file: on an EmptyDir disk that only this replica has (SQLite locks are not reliable on a share). */
const DATA_PATH = "/data";

/** The ids that the spec needs from Azure. */
export interface AppIds {
  environmentId: string;
  identityId: string;
  identityClientId: string;
  tenantId: string;
  image: string;
}

type EnvVar = { name: string; value: string } | { name: string; secretRef: string };
type Secret = { name: string; value: string };

/**
 * The platform dashboard (platform ADR 0009): the status key and the dashboard's endpoint IDs, from the environment
 * of the deploy (the release workflow gives the secret PLATFORM_STATUS_KEY and the variable PLATFORM_DASHBOARD_IDS
 * of the environment poc). Null when either is missing: the deploy then changes nothing for the dashboard.
 */
export interface PlatformStatus {
  /** 64 hexadecimal characters. A secret. */
  key: string;
  /** Endpoint IDs, separated by commas. */
  dashboardIds: string;
}

export function platformStatusFromEnv(env: Record<string, string | undefined>): PlatformStatus | null {
  const key = env.PLATFORM_STATUS_KEY?.trim() ?? "";
  const dashboardIds = env.PLATFORM_DASHBOARD_IDS?.trim() ?? "";
  if (!key || !dashboardIds) return null;
  // Never in a message: the key is a secret.
  if (!/^[0-9a-fA-F]{64}$/.test(key)) throw new Error("PLATFORM_STATUS_KEY is not 64 hexadecimal characters");
  if (!/^[0-9a-fA-F]{64}(,[0-9a-fA-F]{64})*$/.test(dashboardIds.replace(/\s+/g, ""))) {
    throw new Error("PLATFORM_DASHBOARD_IDS: endpoint IDs (64 hexadecimal characters), separated by commas");
  }
  return { key: key.toLowerCase(), dashboardIds: dashboardIds.replace(/\s+/g, "").toLowerCase() };
}

/**
 * The bearer token of the sqliteless database, from the environment of the deploy (the release workflow gives the
 * secret ORCHESTRA_DB_TOKEN). Null for the file store. Never in a message: the token is a secret.
 */
export function dbTokenFromEnv(d: Pick<OrchestraDeployment, "store">, env: Record<string, string | undefined>): string | null {
  if (d.store !== "sqliteless") return null;
  const token = env.ORCHESTRA_DB_TOKEN?.trim() ?? "";
  if (!token) {
    throw new Error("the profile sets store.url (sqliteless), but the environment variable ORCHESTRA_DB_TOKEN is missing or empty: " +
      "set it to the bearer token of the database (it is never in the profile)");
  }
  return token;
}

/** The spec for the screen (--dry-run): the value of each secret replaced. */
export function redactSpec<T extends { properties: { configuration: { secrets: Secret[] } } }>(spec: T): T {
  const copy = structuredClone(spec);
  copy.properties.configuration.secrets = copy.properties.configuration.secrets.map((secret) =>
    "value" in secret ? { ...secret, value: "<secret>" } : secret,
  );
  return copy;
}

/**
 * The container app, as the spec of `az containerapp create|update --yaml` (JSON is YAML). With the platform status,
 * the spec has one secret value, the status key: it goes to Azure through a temporary file and is never printed (redactSpec).
 */
export function appSpec(d: OrchestraDeployment, ids: AppIds, status: PlatformStatus | null = null, dbToken: string | null = null) {
  const n = resourceNames(d);
  const sqliteless = d.store === "sqliteless";
  if (sqliteless && (!d.storeUrl || !dbToken)) throw new Error("the sqliteless store needs store.url and the token (ORCHESTRA_DB_TOKEN)");
  const env: EnvVar[] = [
    { name: "ORCHESTRA_ENTRA_TENANT_ID", value: ids.tenantId },
    { name: "ORCHESTRA_ENTRA_CLIENT_ID", value: d.entraApiClientId },
    { name: "ORCHESTRA_ENTRA_SCOPE", value: d.entraScope },
    { name: "ORCHESTRA_WEB_CLIENT_ID", value: d.webClientId },
    { name: "ORCHESTRA_ALLOWED_USERS", value: JSON.stringify(d.allowedUsers) },
    // The Azure SDK in the service and Litestream use this value to select the identity.
    { name: "AZURE_CLIENT_ID", value: ids.identityClientId },
  ];
  if (d.sand) {
    env.push(
      { name: "ORCHESTRA_SAND_URL", value: d.sand.url },
      { name: "ORCHESTRA_SAND_SCOPE", value: d.sand.scope },
      { name: "ORCHESTRA_SAND_USER_SCOPE", value: d.sand.userScope },
      { name: "ORCHESTRA_SAND_WEB_URL", value: d.sand.webUrl ?? d.sand.url },
      { name: "ORCHESTRA_SAND_MANAGED_IDENTITY_CLIENT_ID", value: ids.identityClientId },
    );
    // The agent tools (POST /sand-relay/mcp); the tenant of the relay token is the tenant of the Orchestra sign-in.
    if (d.sand.relayAudience && d.sand.relayCaller) {
      env.push(
        { name: "ORCHESTRA_SAND_RELAY_AUDIENCE", value: d.sand.relayAudience },
        { name: "ORCHESTRA_SAND_RELAY_CALLER", value: d.sand.relayCaller },
      );
    }
  }
  // The team agents of projects: Orchestra's managed identity calls Agent Plane (app role AgentPlane.Invoke).
  if (d.agentPlane) {
    env.push(
      { name: "ORCHESTRA_AGENTPLANE_URL", value: d.agentPlane.url },
      { name: "ORCHESTRA_AGENTPLANE_SCOPE", value: d.agentPlane.scope },
    );
  }
  const secrets: Secret[] = [];
  if (sqliteless) {
    // The database is on the sqliteless service: the lease, the restore and Litestream run there, not in this app.
    secrets.push({ name: "orchestra-db-token", value: dbToken! });
    env.push(
      { name: "ORCHESTRA_DB_URL", value: d.storeUrl! },
      { name: "ORCHESTRA_DB_TOKEN", secretRef: "orchestra-db-token" },
    );
  } else {
    env.push(
      { name: "ORCHESTRA_DB", value: `${DATA_PATH}/orchestra.db` },
      { name: "ORCHESTRA_REPLICA_ACCOUNT", value: n.storage },
      { name: "ORCHESTRA_REPLICA_CONTAINER", value: n.replicaContainer },
      { name: "ORCHESTRA_ARCHIVE_CONTAINER", value: n.archiveContainer },
      { name: "ORCHESTRA_REPLICA_PATH", value: n.replicaPath },
      { name: "ORCHESTRA_REPLICA_SYNC_INTERVAL", value: d.syncInterval },
      // The read extension of Litestream reads this value when it loads.
      { name: "LITESTREAM_REPLICA_URL", value: `abs://${n.storage}@${n.replicaContainer}/${n.replicaPath}` },
    );
  }
  if (status) {
    secrets.push({ name: "platform-status-key", value: status.key });
    env.push(
      { name: "PLATFORM_STATUS_KEY", secretRef: "platform-status-key" },
      { name: "PLATFORM_DASHBOARD_IDS", value: status.dashboardIds },
    );
  }
  return {
    location: d.location,
    identity: { type: "UserAssigned", userAssignedIdentities: { [ids.identityId]: {} } },
    properties: {
      managedEnvironmentId: ids.environmentId,
      configuration: {
        activeRevisionsMode: "Single",
        ingress: { external: true, targetPort: 8080, transport: "auto", allowInsecure: false },
        secrets,
      },
      template: {
        containers: [
          {
            name: "orchestra-control",
            image: ids.image,
            resources: { cpu: 0.25, memory: "0.5Gi" },
            env,
            // With sqliteless no disk: the empty lists also take the disk of the file store off an app that had it.
            volumeMounts: sqliteless ? [] : [{ volumeName: "data", mountPath: DATA_PATH }],
            probes: [
              // Ready: reads work. A new revision gets traffic before it is the writer, and holds the writes.
              { type: "Startup", httpGet: { path: "/ready", port: 8080 }, periodSeconds: 3, failureThreshold: 40 },
              { type: "Liveness", tcpSocket: { port: 8080 }, periodSeconds: 30 },
              { type: "Readiness", httpGet: { path: "/ready", port: 8080 }, periodSeconds: 5 },
            ],
          },
        ],
        volumes: sqliteless ? [] : [{ name: "data", storageType: "EmptyDir" }],
        // Time for the last sync to Blob Storage and for the release of the lease.
        terminationGracePeriodSeconds: 30,
        // One replica at most. During a deploy two revisions run together: the blob lease selects the writer.
        scale: {
          minReplicas: d.minReplicas,
          maxReplicas: 1,
          rules: [{ name: "http", http: { metadata: { concurrentRequests: "50" } } }],
        },
      },
    },
  };
}

/** Entra commands for an operator. The deploy script prints these and never executes them. */
export function sandEntraCommands(d: OrchestraDeployment, servicePrincipalObjectId: string): string[] {
  if (!d.sand) return [];
  const resource = d.sand.scope.slice(0, -"/.default".length);
  const sandApiClientId = resource.slice("api://".length);
  const delegatedScope = d.sand.userScope.slice(d.sand.userScope.lastIndexOf("/") + 1);
  const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
  return [
    `az ad app role assignment create --assignee-object-id ${quote(servicePrincipalObjectId)} --assignee-principal-type ServicePrincipal --app-role-id "$(az ad app show --id ${quote(sandApiClientId)} --query "appRoles[?value=='Sand.Service' && isEnabled && contains(allowedMemberTypes, 'Application')].id | [0]" -o tsv)" --resource-id "$(az ad sp show --id ${quote(sandApiClientId)} --query id -o tsv)"`,
    `az ad app permission add --id ${quote(d.webClientId)} --api ${quote(sandApiClientId)} --api-permissions "$(az ad app show --id ${quote(sandApiClientId)} --query "api.oauth2PermissionScopes[?value=='${delegatedScope}' && isEnabled].id | [0]" -o tsv)=Scope"`,
    `az ad app permission admin-consent --id ${quote(d.webClientId)}`,
  ];
}

/** The Log Analytics workspace and the Container Apps environment. The workspace key is read inside the template. */
export function environmentTemplate(d: OrchestraDeployment) {
  const n = resourceNames(d);
  const workspace = `resourceId('Microsoft.OperationalInsights/workspaces', '${n.logs}')`;
  return {
    $schema: "https://schema.management.azure.com/schemas/2019-04-01/deploymentTemplate.json#",
    contentVersion: "1.0.0.0",
    resources: [
      {
        type: "Microsoft.OperationalInsights/workspaces",
        apiVersion: "2023-09-01",
        name: n.logs,
        location: d.location,
        properties: { sku: { name: "PerGB2018" }, retentionInDays: 30 },
      },
      {
        type: "Microsoft.App/managedEnvironments",
        apiVersion: "2024-03-01",
        name: n.environment,
        location: d.location,
        dependsOn: [`[${workspace}]`],
        properties: {
          appLogsConfiguration: {
            destination: "log-analytics",
            logAnalyticsConfiguration: {
              customerId: `[reference(${workspace}, '2023-09-01').customerId]`,
              sharedKey: `[listKeys(${workspace}, '2023-09-01').primarySharedKey]`,
            },
          },
        },
      },
    ],
  };
}

type HealthFetcher = (url: string, init?: RequestInit) => Promise<Response>;

type HealthCheckOptions = {
  fetcher?: HealthFetcher;
  listRevisionImages?: (timeoutMs: number) => Promise<string[] | undefined>;
  timeoutMs?: number;
  intervalMs?: number;
  maxWaitMs?: number;
  now?: () => number;
  sleep?: (milliseconds: number) => Promise<void>;
  log?: (message: string) => void;
};

function imageHasTag(image: string, tag: string): boolean {
  return image === tag || image.endsWith(`:${tag}`);
}

function healthImageTags(value: unknown): string[] {
  if (!value || typeof value !== "object" || Array.isArray(value)) return [];
  const tags: string[] = [];
  if ("imageTag" in value && typeof value.imageTag === "string") tags.push(value.imageTag);
  if ("tag" in value && typeof value.tag === "string") tags.push(value.tag);
  if ("image" in value && typeof value.image === "string") tags.push(value.image);
  return tags;
}

/** Polls health until the deployed revision is serving, or returns 2 when verification times out. */
export async function checkDeploymentHealth(
  url: string,
  expectedTag: string,
  options: HealthCheckOptions = {},
): Promise<0 | 2> {
  const fetcher = options.fetcher ?? fetch;
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? ((milliseconds: number) => Bun.sleep(milliseconds));
  const log = options.log ?? console.log;
  const timeoutMs = options.timeoutMs ?? 20_000;
  const intervalMs = options.intervalMs ?? 5_000;
  const deadline = now() + (options.maxWaitMs ?? 5 * 60_000);

  while (now() < deadline) {
    try {
      const requestTimeout = Math.max(1, Math.ceil(Math.min(timeoutMs, deadline - now())));
      const response = await fetcher(url, { signal: AbortSignal.timeout(requestTimeout) });
      const body = await response.text();
      if (now() >= deadline) break;
      if (response.status !== 200) {
        log(`  GET /healthz: HTTP ${response.status}: ${body.slice(0, 200)}`);
      } else {
        let health: unknown;
        try {
          health = JSON.parse(body);
        } catch {
          log(`  GET /healthz: HTTP ${response.status}: ${body.slice(0, 200)}`);
        }
        if (health !== undefined) {
          const tags = healthImageTags(health);
          if (!health || typeof health !== "object" || Array.isArray(health) || !("ok" in health) || health.ok !== true) {
            log(`  GET /healthz: HTTP ${response.status} (health not ready): ${body.slice(0, 200)}`);
          } else if (tags.length > 0 && !tags.some((tag) => imageHasTag(tag, expectedTag))) {
            log(`  GET /healthz: HTTP ${response.status} (expected image tag ${expectedTag}): ${body.slice(0, 200)}`);
          } else {
            let revisionImages: string[] | undefined;
            try {
              revisionImages = await options.listRevisionImages?.(Math.max(1, Math.ceil(Math.min(timeoutMs, deadline - now()))));
              if (now() >= deadline) break;
            } catch {
              // Health remains the readiness signal if Azure's optional revision metadata is unavailable.
            }
            if (revisionImages?.length && !revisionImages.some((image) => imageHasTag(image, expectedTag))) {
              log(`  GET /healthz: HTTP ${response.status} (active revision does not show image tag ${expectedTag}): ${body.slice(0, 200)}`);
            } else {
              log(`  GET /healthz: ${JSON.stringify(health)}`);
              return 0;
            }
          }
        }
      }
    } catch {
      log("  GET /healthz: request timed out or failed; retrying");
    }
    const delay = Math.min(intervalMs, deadline - now());
    if (delay > 0) await sleep(delay);
  }
  return 2;
}

async function main(): Promise<void> {
  const configPath = parseArgs({ options: { config: { type: "string" } }, strict: false, allowPositionals: true }).values.config;
  let d: OrchestraDeployment;
  try {
    d = parseDeployment(process.argv.slice(2), typeof configPath === "string" ? await Bun.file(configPath).text() : undefined);
  } catch (error) {
    console.error(`deploy-orchestra: ${(error as Error).message}`);
    process.exit(2);
  }
  // The platform dashboard is optional: a bad value is a warning, and the app gets no status settings.
  let status: PlatformStatus | null = null;
  try {
    status = platformStatusFromEnv(process.env);
  } catch (error) {
    console.warn(`deploy-orchestra: warning: platform dashboard skipped: ${(error as Error).message}`);
  }
  let dbToken: string | null;
  try {
    dbToken = dbTokenFromEnv(d, process.env);
  } catch (error) {
    // "error" in the line: the release workflow prints only the lines with "error" or "fail" of the deploy log.
    console.error(`deploy-orchestra: error: ${(error as Error).message}`);
    process.exit(2);
  }
  const n = resourceNames(d);
  const sub = ["--subscription", d.subscription];
  const rg = [...sub, "--resource-group", d.resourceGroup];

  /** Runs the Azure CLI. The output does not go to the screen, because it can have secrets. --dry-run only prints. */
  async function az(args: string[], options: { allowFailure?: boolean; timeoutMs?: number } = {}): Promise<string> {
    if (d.dryRun) {
      console.log(`  az ${args.map((a) => (/\s/.test(a) ? JSON.stringify(a) : a)).join(" ")}`);
      return "";
    }
    const command = process.platform === "win32" ? ["cmd", "/c", "az", ...args] : ["az", ...args];
    const child = Bun.spawn(command, { stdin: "ignore", stdout: "pipe", stderr: "pipe" });
    const timer = options.timeoutMs === undefined ? undefined : setTimeout(() => child.kill(), options.timeoutMs);
    try {
      const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
      if (code !== 0 && !options.allowFailure) throw new Error(`az ${args.slice(0, 3).join(" ")} failed:\n${err.trim()}`);
      return code === 0 ? out.trim() : "";
    } finally {
      clearTimeout(timer);
    }
  }
  /** Docker buildx is there when `docker buildx version` succeeds. */
  async function hasBuildx(): Promise<boolean> {
    try {
      const child = Bun.spawn(["docker", "buildx", "version"], { stdin: "ignore", stdout: "ignore", stderr: "ignore" });
      return (await child.exited) === 0;
    } catch {
      return false;
    }
  }
  /** Runs docker in the repository root; its output (the build and the push) goes to the screen. */
  async function docker(args: string[]): Promise<void> {
    const child = Bun.spawn(["docker", ...args], { cwd: join(import.meta.dir, ".."), stdin: "ignore", stdout: "inherit", stderr: "inherit" });
    if ((await child.exited) !== 0) throw new Error(`docker ${args.slice(0, 2).join(" ")} failed (the output is above)`);
  }
  const exists = async (args: string[]) => !d.dryRun && (await az([...args, "--query", "id", "-o", "tsv"], { allowFailure: true })) !== "";
  const read = async (args: string[], dry: string) => (d.dryRun ? (await az(args), dry) : az(args));
  const step = (text: string) => console.log(`\n== ${text}`);
  /** A temporary file for a body, a spec or a secret; it is removed after `work`, also on a failure. */
  async function withFile<T>(name: string, text: string, work: (path: string) => Promise<T>): Promise<T> {
    const path = join(tmpdir(), `orchestra-${name}-${crypto.randomUUID()}`);
    await Bun.write(path, text);
    try {
      return await work(path);
    } finally {
      await Bun.file(path).delete();
    }
  }
  const role = (assignee: string, type: "User" | "ServicePrincipal", name: string, scope: string) =>
    az(["role", "assignment", "create", "--assignee-object-id", assignee, "--assignee-principal-type", type, "--role", name, "--scope", scope, "-o", "none"], { allowFailure: true });

  /** A role of a service principal: kept when it is there, else made (that needs the right to assign roles). */
  async function ensureRole(assignee: string, name: string, scope: string): Promise<void> {
    if (!d.dryRun) {
      const have = await az(["role", "assignment", "list", "--assignee", assignee, "--role", name, "--scope", scope, "--query", "[0].id", "-o", "tsv"], { allowFailure: true });
      if (have) return;
    }
    await role(assignee, "ServicePrincipal", name, scope);
    if (!d.dryRun && !(await az(["role", "assignment", "list", "--assignee", assignee, "--role", name, "--scope", scope, "--query", "[0].id", "-o", "tsv"], { allowFailure: true }))) {
      console.warn(`  Warning: the identity has no "${name}" on ${scope}, and this sign-in cannot give it. An Owner gives it.`);
    }
  }

  if (d.dryRun) console.log("Dry run: the az commands are printed, not run. Reads print too and give a placeholder.");
  console.log(`store: ${d.store}, min replicas: ${d.minReplicas}`);

  step(d.skipEntra ? "Entra: skipped (--skip-entra)" : "Entra: the Orchestra app registration (reuse, never create)");
  const tenantId = await read(["account", "show", ...sub, "--query", "tenantId", "-o", "tsv"], "<tenant>");
  if (!d.dryRun && !d.skipEntra) {
    const app = JSON.parse(await az(["ad", "app", "show", "--id", d.entraApiClientId, "-o", "json"])) as {
      identifierUris?: string[];
      api?: { oauth2PermissionScopes?: { value: string; isEnabled: boolean }[] };
    };
    const scopes = app.api?.oauth2PermissionScopes ?? [];
    if (!scopes.some((s) => s.value === d.entraScope && s.isEnabled)) {
      throw new Error(`the Orchestra registration does not expose the scope "${d.entraScope}" (it has: ${scopes.map((s) => s.value).join(", ") || "none"})`);
    }
    if (!(app.identifierUris ?? []).includes(`api://${d.entraApiClientId}`)) {
      throw new Error(`the Orchestra registration has no identifier api://${d.entraApiClientId}; tokens would not have the audience`);
    }
  }

  step("Base resources");
  await az(["group", "create", ...sub, "--name", d.resourceGroup, "--location", d.location, "-o", "none"]);
  await az(["identity", "create", ...rg, "--name", n.identity, "-o", "none"]);
  const identityId = await read(["identity", "show", ...rg, "--name", n.identity, "--query", "id", "-o", "tsv"], "<identity id>");
  const principalId = await read(["identity", "show", ...rg, "--name", n.identity, "--query", "principalId", "-o", "tsv"], "<principal id>");
  const identityClientId = await read(["identity", "show", ...rg, "--name", n.identity, "--query", "clientId", "-o", "tsv"], "<identity client id>");
  if (d.sand) {
    step("Entra: operator grants for Sand (printed only; not run)");
    console.log(`  service principal object ID of ${n.identity}: ${principalId}`);
    for (const command of sandEntraCommands(d, principalId)) console.log(`  ${command}`);
    console.log("  A person grants Orchestra in Sand Settings -> Services.");
  }
  // The workspace and the environment as one small ARM deployment: the shared key of the workspace stays in Azure
  // Resource Manager (listKeys in the template), not on a command line.
  await withFile("env-template.json", JSON.stringify(environmentTemplate(d)), (template) =>
    az(["deployment", "group", "create", ...rg, "--name", `${d.prefix}-environment`, "--template-file", template, "-o", "none"]),
  );
  const environmentId = await read(["containerapp", "env", "show", ...rg, "--name", n.environment, "--query", "id", "-o", "tsv"], "<environment id>");

  if (d.store === "sqliteless") {
    step(`Store: sqliteless at ${d.storeUrl} (the token is a secret of the app)`);
    // Not deleted: a rollback to the file store (a profile without store) uses the storage account again.
    console.log(`  the storage account ${n.storage} of the file store is not changed and the app does not use it (kept for a rollback)`);
  } else {
    step("Store: SQLite with Litestream in Blob Storage (no secret)");
    if (!(await exists(["storage", "account", "show", ...rg, "--name", n.storage]))) {
      // Only the identity of the service reads the copy: shared keys and public blobs are off.
      await az([
        "storage", "account", "create", ...rg, "--name", n.storage, "--location", d.location, "--sku", "Standard_LRS",
        "--kind", "StorageV2", "--allow-shared-key-access", "false", "--allow-blob-public-access", "false",
        "--min-tls-version", "TLS1_2", "--https-only", "true", "-o", "none",
      ]);
    }
    await az(["storage", "container-rm", "create", ...rg, "--storage-account", n.storage, "--name", n.replicaContainer, "-o", "none"], { allowFailure: true });
    await az(["storage", "container-rm", "create", ...rg, "--storage-account", n.storage, "--name", n.archiveContainer, "-o", "none"], { allowFailure: true });
    const storageId = await read(["storage", "account", "show", ...rg, "--name", n.storage, "--query", "id", "-o", "tsv"], "<storage id>");
    // The writer needs "Contributor": Litestream writes the copy, the handoff writes the lease blob.
    await ensureRole(principalId, "Storage Blob Data Contributor", storageId);
  }

  step("Service image");
  const tag = d.imageTag ?? (d.dryRun ? "<git short sha>" : (await Bun.$`git rev-parse --short HEAD`.text()).trim());
  const image = imageName(tag);
  // A tag is built once: a redeploy of a release (the manual run of the release workflow) uses the image that is there.
  // A missing image is built here with Docker buildx (--build local) or is an error (--build none); never az acr build.
  const present = !d.dryRun && (await imageInGhcr(tag));
  if (d.dryRun) {
    const plan = imagePlan({ tag, mode: d.build, present: false, buildx: true });
    if (plan.kind === "build") {
      console.log(`  if the image is not in GHCR (--build local, after docker login ghcr.io):\n    docker ${plan.build.join(" ")}`);
    } else if (plan.kind === "error") {
      console.log(`  if the image is not in GHCR: ${plan.message}`);
    }
  } else {
    const plan = imagePlan({ tag, mode: d.build, present, buildx: present || d.build === "none" ? false : await hasBuildx() });
    if (plan.kind === "error") throw new Error(plan.message);
    if (plan.kind === "present") console.log(`  ${image} is in GHCR: no build`);
    else {
      console.log(`  ${image} is not in GHCR: built here with Docker buildx and pushed`);
      await docker(plan.build);
    }
  }

  step("Service");
  console.log(status ? "  platform dashboard: status key and dashboard IDs set" : "  platform dashboard: off");
  const spec = appSpec(d, { environmentId, identityId, identityClientId, tenantId, image }, status, dbToken);
  if (d.dryRun) console.log(`  the spec (no secret values):\n${JSON.stringify(redactSpec(spec), null, 2).replace(/^/gm, "    ")}`);
  const verb = (await exists(["containerapp", "show", ...rg, "--name", d.appName])) ? "update" : "create";
  await withFile("app.yaml", JSON.stringify(spec), (file) => az(["containerapp", verb, ...rg, "--name", d.appName, "--yaml", file, "-o", "none"]));
  const fqdn = await read(["containerapp", "show", ...rg, "--name", d.appName, "--query", "properties.configuration.ingress.fqdn", "-o", "tsv"], "<app address>");

  step(d.skipEntra ? "Entra: the SPA redirect address, skipped (--skip-entra)" : "Entra: the SPA redirect address of the web app (additive)");
  const redirect = `https://${fqdn}/app/`;
  if (d.skipEntra) {
    console.log(`  (not checked: ${redirect} must be a SPA redirect address of ${d.webClientId})`);
  } else if (!d.dryRun) {
    const objectId = await az(["ad", "app", "show", "--id", d.webClientId, "--query", "id", "-o", "tsv"]);
    const now = JSON.parse((await az(["ad", "app", "show", "--id", d.webClientId, "--query", "spa.redirectUris", "-o", "json"])) || "[]") as string[];
    if (!now.includes(redirect)) {
      await withFile("spa.json", JSON.stringify({ spa: { redirectUris: [...now, redirect] } }), (file) =>
        az(["rest", "--method", "PATCH", "--url", `https://graph.microsoft.com/v1.0/applications/${objectId}`, "--headers", "Content-Type=application/json", "--body", `@${file}`, "-o", "none"]),
      );
    }
  } else {
    console.log(`  (adds ${redirect} to the SPA redirect addresses of ${d.webClientId} when it is not there)`);
  }

  step("Check");
  if (!d.dryRun) {
    const result = await checkDeploymentHealth(`https://${fqdn}/healthz`, tag, {
      listRevisionImages: async (timeoutMs) => {
        const output = await az([
          "containerapp", "revision", "list", ...rg, "--name", d.appName,
          "--query", "[?properties.active].properties.template.containers[0].image", "-o", "tsv",
        ], { allowFailure: true, timeoutMs });
        const images = output.split(/\r?\n/).map((image) => image.trim()).filter(Boolean);
        return images.length ? images : undefined;
      },
    });
    if (result === 2) {
      console.warn(`  Warning: deployment applied but not verified within 5 minutes (expected image tag ${tag}).`);
      console.warn(`  Check revision state with: az containerapp revision list --name ${d.appName} ${rg.join(" ")} -o table`);
      process.exitCode = 2;
    }
  }
  console.log(`\nOrchestra: ${redirect}`);
}

if (import.meta.main) {
  await main().catch((error) => {
    console.error(`deploy-orchestra: ${(error as Error).message}`);
    process.exit(1);
  });
}
