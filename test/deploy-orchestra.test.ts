// The profile parsing of the Orchestra deploy (scripts/deploy-orchestra.ts). No Azure call.
import { expect, test } from "bun:test";
import fileStoreBaseline from "./fixtures/deploy-orchestra-file-store.json";
import { appSpec, buildxArgs, checkDeploymentHealth, dbTokenFromEnv, environmentTemplate, IMAGE_REPOSITORY, imageName, imagePlan, parseDeployment, platformStatusFromEnv, POSTGRES_REMOVED, redactSpec, resourceNames, sandEntraCommands } from "../scripts/deploy-orchestra.ts";

const API = "22222222-2222-2222-2222-222222222222";
const USER = "33333333-3333-3333-3333-33333333AAAA";
const profile = JSON.stringify({
  subscription: "sub", resourceGroup: "orchestra-rg", entraApiClientId: API, allowedUsers: [USER],
});

test("a profile with defaults, and a flag wins over the profile", () => {
  const d = parseDeployment(["--config", "p.json"], profile);
  expect(d).toMatchObject({
    subscription: "sub", resourceGroup: "orchestra-rg", location: "eastus2", prefix: "orchestra",
    appName: "orchestra-control", entraApiClientId: API, entraScope: "user_impersonation", webClientId: API,
    allowedUsers: [USER.toLowerCase()], store: "sqlite", syncInterval: "1s", minReplicas: 0, imageTag: null, dryRun: false,
  });
  expect(parseDeployment(["--config", "p.json", "--resource-group", "other", "--dry-run"], profile)).toMatchObject({ resourceGroup: "other", dryRun: true });
  const names = resourceNames(d);
  expect(names).toEqual({
    identity: "orchestra-id", logs: "orchestra-logs", environment: "orchestra-env", storage: names.storage,
    replicaContainer: "sqlite", archiveContainer: "archive", replicaPath: "orchestra",
  });
  expect(names.storage).toMatch(/^orchestrast[0-9a-f]{8}$/);
  expect(resourceNames({ ...d, resourceGroup: "other" }).storage).not.toBe(names.storage);
  expect(resourceNames({ ...d, prefix: "a-very-long-orchestra-prefix-1" }).storage).toHaveLength(24);
  expect(parseDeployment(["--config", "p.json", "--store", "sqlite", "--min-replicas", "1"], profile)).toMatchObject({ store: "sqlite", minReplicas: 1 });
});

test("the profile is checked before any Azure call", () => {
  const bad = (fields: Record<string, unknown>) => () =>
    parseDeployment(["--config", "p.json"], JSON.stringify({ ...JSON.parse(profile), ...fields }));
  expect(bad({ password: "x" })).toThrow('unknown field "password"');
  expect(bad({ entraApiClientId: "Orchestra" })).toThrow("client ID");
  expect(bad({ allowedUsers: [] })).toThrow("nonempty");
  expect(bad({ allowedUsers: ["me@example.com"] })).toThrow("object IDs");
  expect(bad({ prefix: "Bad_Prefix" })).toThrow("prefix");
  expect(bad({ minReplicas: 9 })).toThrow("minReplicas");
  expect(bad({ minReplicas: 2 })).toThrow("0 or 1");
  expect(bad({ store: "cosmos" })).toThrow("store must be sqlite (the file store)");
  expect(bad({ syncInterval: "soon" })).toThrow("syncInterval");
  // The field registry (Azure) is gone: an old profile that still has it is accepted, and it changes nothing.
  expect(parseDeployment(["--config", "p.json"], JSON.stringify({ ...JSON.parse(profile), registry: "orchestraacr" })).resourceGroup).toBe("orchestra-rg");
  expect(() => parseDeployment([], undefined)).toThrow("give --");
  expect(() => parseDeployment(["--nope"], profile)).toThrow();
});

const SAND_API = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const ORCHESTRA_WEB = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";
const sand = {
  url: "https://sand.example.test",
  scope: `api://${SAND_API}/.default`,
  userScope: `api://${SAND_API}/sand.use`,
};

test("Sand profile enables managed-identity env and prints only operator Entra commands", () => {
  const d = parseDeployment(["--config", "p.json"], JSON.stringify({
    ...JSON.parse(profile), webClientId: ORCHESTRA_WEB, sand,
  }));
  expect(d.sand).toEqual(sand);
  expect(envOf(appSpec(d, ids))).toEqual(expect.arrayContaining([
    { name: "ORCHESTRA_SAND_URL", value: sand.url },
    { name: "ORCHESTRA_SAND_SCOPE", value: sand.scope },
    { name: "ORCHESTRA_SAND_USER_SCOPE", value: sand.userScope },
    { name: "ORCHESTRA_SAND_WEB_URL", value: sand.url },
    { name: "ORCHESTRA_SAND_MANAGED_IDENTITY_CLIENT_ID", value: ids.identityClientId },
  ]));
  expect(JSON.stringify(appSpec(d, ids))).not.toContain("ORCHESTRA_SAND_CLIENT_SECRET");
  expect(sandEntraCommands(d, "cccccccc-cccc-cccc-cccc-cccccccccccc")).toEqual([
    expect.stringContaining("--assignee-object-id 'cccccccc-cccc-cccc-cccc-cccccccccccc'"),
    expect.stringContaining(`--id '${ORCHESTRA_WEB}' --api '${SAND_API}'`),
    `az ad app permission admin-consent --id '${ORCHESTRA_WEB}'`,
  ]);
  expect(sandEntraCommands(parseDeployment(["--config", "p.json"], profile), "principal")).toEqual([]);
  // The service caller is the managed identity, so the web app may be the Orchestra app registration itself.
  expect(parseDeployment(["--config", "p.json"], JSON.stringify({ ...JSON.parse(profile), sand })).webClientId).toBe(JSON.parse(profile).entraApiClientId.toLowerCase());
});

test("Sand profile URLs, scopes, and object shape are validated before Azure use", () => {
  const bad = (sand: unknown) => () => parseDeployment(["--config", "p.json"], JSON.stringify({ ...JSON.parse(profile), sand }));
  expect(bad({ ...sand, url: "http://sand.example.test" })).toThrow(/HTTPS/);
  expect(bad({ ...sand, webUrl: "http://sand.example.test" })).toThrow(/HTTPS/);
  expect(bad({ ...sand, scope: "sand.use" })).toThrow(/\.default/);
  expect(bad({ ...sand, userScope: "api://bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb/sand.use" })).toThrow(/same Sand API/);
  expect(bad({ ...sand, clientSecret: "never" })).toThrow('unknown field "clientSecret"');
  expect(bad({ ...sand, relayAudience: `api://${SAND_API}` })).toThrow(/both/);
  expect(bad({ ...sand, relayCaller: SAND_API })).toThrow(/both/);
  expect(bad({ ...sand, relayAudience: "orchestra", relayCaller: SAND_API })).toThrow(/relayAudience/);
  expect(bad({ ...sand, relayAudience: SAND_API, relayCaller: "sand-identity" })).toThrow(/relayCaller/);
});

test("the Sand relay settings turn on the agent tools; without them the relay env is not set", () => {
  const RELAY_AUDIENCE = `api://${ORCHESTRA_WEB}`;
  const SAND_IDENTITY = "dddddddd-dddd-dddd-dddd-dddddddddddd";
  const withRelay = parseDeployment(["--config", "p.json"], JSON.stringify({
    ...JSON.parse(profile), sand: { ...sand, relayAudience: RELAY_AUDIENCE, relayCaller: SAND_IDENTITY },
  }));
  expect(envOf(appSpec(withRelay, ids))).toEqual(expect.arrayContaining([
    { name: "ORCHESTRA_SAND_RELAY_AUDIENCE", value: RELAY_AUDIENCE },
    { name: "ORCHESTRA_SAND_RELAY_CALLER", value: SAND_IDENTITY },
  ]));
  const without = parseDeployment(["--config", "p.json"], JSON.stringify({ ...JSON.parse(profile), sand }));
  expect(envOf(appSpec(without, ids)).some((item) => item.name.startsWith("ORCHESTRA_SAND_RELAY_"))).toBe(false);
});

test("the agentPlane profile field sets the Agent Plane env; a bad value stops before Azure use", () => {
  const agentPlane = { url: "https://agentplane.example.test", scope: "api://eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee/.default" };
  const withAgentPlane = parseDeployment(["--config", "p.json"], JSON.stringify({ ...JSON.parse(profile), agentPlane }));
  expect(withAgentPlane.agentPlane).toEqual(agentPlane);
  expect(envOf(appSpec(withAgentPlane, ids))).toEqual(expect.arrayContaining([
    { name: "ORCHESTRA_AGENTPLANE_URL", value: agentPlane.url },
    { name: "ORCHESTRA_AGENTPLANE_SCOPE", value: agentPlane.scope },
  ]));
  expect(envOf(appSpec(parseDeployment(["--config", "p.json"], profile), ids)).some((item) => item.name.startsWith("ORCHESTRA_AGENTPLANE_"))).toBe(false);
  const bad = (value: unknown) => () => parseDeployment(["--config", "p.json"], JSON.stringify({ ...JSON.parse(profile), agentPlane: value }));
  expect(bad({ ...agentPlane, url: "http://agentplane.example.test" })).toThrow(/HTTPS/);
  expect(bad({ ...agentPlane, scope: "agentplane" })).toThrow(/\.default/);
  expect(bad({ ...agentPlane, token: "never" })).toThrow('unknown field "token"');
  expect(bad("https://agentplane.example.test")).toThrow(/object/);
});

const ids = {
  environmentId: "/env", identityId: "/id", identityClientId: "client", tenantId: "tenant", image: "ghcr.io/nquandt/orchestra-control:t",
};
const envOf = (spec: ReturnType<typeof appSpec>) => spec.properties.template.containers[0]!.env;

test("the default spec: SQLite on its own disk, Litestream to Blob Storage, sleep at zero, one replica, no secret", () => {
  const d = parseDeployment(["--config", "p.json"], profile);
  const spec = appSpec(d, ids);
  expect(envOf(spec).every((item) => !item.name.startsWith("ORCHESTRA_SAND_"))).toBe(true);
  const n = resourceNames(d);
  expect(spec.properties.configuration.secrets).toEqual([]);
  expect(spec.properties.template.scale).toMatchObject({ minReplicas: 0, maxReplicas: 1 });
  expect(spec.properties.template.volumes).toEqual([{ name: "data", storageType: "EmptyDir" }]);
  expect(spec.properties.template.terminationGracePeriodSeconds).toBe(30);
  expect(envOf(spec)).toEqual(expect.arrayContaining([
    { name: "ORCHESTRA_DB", value: "/data/orchestra.db" },
    { name: "ORCHESTRA_REPLICA_ACCOUNT", value: n.storage },
    { name: "LITESTREAM_REPLICA_URL", value: `abs://${n.storage}@sqlite/orchestra` },
    { name: "ORCHESTRA_ARCHIVE_CONTAINER", value: "archive" },
    { name: "AZURE_CLIENT_ID", value: "client" },
  ]));
  expect(JSON.stringify(spec)).not.toContain("ORCHESTRA_DB_PASSWORD");
  expect(JSON.stringify(spec.properties.template.containers[0]!.probes)).toContain("/ready");
});

test("the platform dashboard: only when both values are set; the key is a secret that is never printed", () => {
  const key = "ab".repeat(32);
  const dash = "cd".repeat(32);
  expect(platformStatusFromEnv({})).toBeNull();
  expect(platformStatusFromEnv({ PLATFORM_STATUS_KEY: key })).toBeNull();
  expect(platformStatusFromEnv({ PLATFORM_DASHBOARD_IDS: dash })).toBeNull();
  expect(() => platformStatusFromEnv({ PLATFORM_STATUS_KEY: "short", PLATFORM_DASHBOARD_IDS: dash })).toThrow("64 hexadecimal");
  expect(() => platformStatusFromEnv({ PLATFORM_STATUS_KEY: key, PLATFORM_DASHBOARD_IDS: "nope" })).toThrow("PLATFORM_DASHBOARD_IDS");
  try {
    platformStatusFromEnv({ PLATFORM_STATUS_KEY: `${key}0`, PLATFORM_DASHBOARD_IDS: dash });
  } catch (error) {
    expect((error as Error).message).not.toContain(key);
  }
  const status = platformStatusFromEnv({ PLATFORM_STATUS_KEY: key.toUpperCase(), PLATFORM_DASHBOARD_IDS: `${dash}, ${"ef".repeat(32)}` })!;
  expect(status).toEqual({ key, dashboardIds: `${dash},${"ef".repeat(32)}` });

  const d = parseDeployment(["--config", "p.json"], profile);
  expect(appSpec(d, ids)).toEqual(appSpec(d, ids, null));
  const spec = appSpec(d, ids, status);
  expect(spec.properties.configuration.secrets).toEqual([{ name: "platform-status-key", value: key }]);
  expect(envOf(spec)).toEqual(expect.arrayContaining([
    { name: "PLATFORM_STATUS_KEY", secretRef: "platform-status-key" },
    { name: "PLATFORM_DASHBOARD_IDS", value: status.dashboardIds },
  ]));
  const shown = JSON.stringify(redactSpec(spec));
  expect(shown).not.toContain(key);
  expect(shown).toContain("<secret>");
  expect(spec.properties.configuration.secrets[0]).toEqual({ name: "platform-status-key", value: key }); // not changed
});

test("the removed PostgreSQL store: a profile or a flag that still has it stops the deploy", () => {
  const withProfile = (fields: Record<string, unknown>) => () =>
    parseDeployment(["--config", "p.json"], JSON.stringify({ ...JSON.parse(profile), ...fields }));
  expect(withProfile({ store: "postgres" })).toThrow(POSTGRES_REMOVED);
  expect(withProfile({ dbSku: "Standard_B1ms" })).toThrow(`the profile field dbSku is removed: ${POSTGRES_REMOVED}`);
  expect(() => parseDeployment(["--config", "p.json", "--store", "postgres", "--min-replicas", "1"], profile)).toThrow(POSTGRES_REMOVED);
  expect(() => parseDeployment(["--config", "p.json", "--store=postgres"], profile)).toThrow(POSTGRES_REMOVED);
  expect(() => parseDeployment(["--config", "p.json", "--db-sku", "Standard_B1ms"], profile)).toThrow(`the flag --db-sku is removed: ${POSTGRES_REMOVED}`);
  expect(() => parseDeployment(["--config", "p.json", "--db-sku=Standard_B1ms"], profile)).toThrow("--db-sku is removed");
  expect(POSTGRES_REMOVED).toStartWith("PostgreSQL is no longer supported; Orchestra uses SQLite with Litestream.");
});

test("the workspace key stays in the environment template", () => {
  const text = JSON.stringify(environmentTemplate(parseDeployment(["--config", "p.json"], profile)));
  expect(text).toContain("listKeys(resourceId('Microsoft.OperationalInsights/workspaces', 'orchestra-logs')");
});

test("the deployment check retries non-JSON health responses until JSON is ready", async () => {
  const responses = [
    new Response("activating", { status: 200 }),
    new Response(JSON.stringify({ ok: true, db: "ok", version: "0.1.0" }), { status: 200 }),
  ];
  const logs: string[] = [];
  const result = await checkDeploymentHealth("https://example.test/healthz", "abc1234", {
    fetcher: async () => responses.shift()!,
    sleep: async () => {},
    listRevisionImages: async () => undefined,
    log: (message) => logs.push(message),
  });
  expect(result).toBe(0);
  expect(logs).toEqual([
    "  GET /healthz: HTTP 200: activating",
    '  GET /healthz: {"ok":true,"db":"ok","version":"0.1.0"}',
  ]);
});

test("the deployment check returns exit code 2 at its deadline", async () => {
  let time = 0;
  const result = await checkDeploymentHealth("https://example.test/healthz", "abc1234", {
    maxWaitMs: 5_000,
    fetcher: async () => new Response("still activating", { status: 503 }),
    now: () => time,
    sleep: async (milliseconds) => { time += milliseconds; },
    log: () => {},
  });
  expect(result).toBe(2);
});

test("the image is in GHCR, public: no Azure registry and no registry role in the app", () => {
  expect(IMAGE_REPOSITORY).toBe("ghcr.io/nquandt/orchestra-control");
  expect(imageName("v5.4.0")).toBe("ghcr.io/nquandt/orchestra-control:v5.4.0");
  const spec = appSpec(parseDeployment(["--config", "p.json"], profile), ids);
  expect(spec.properties.configuration).not.toHaveProperty("registries");
  expect(parseDeployment(["--config", "p.json", "--skip-entra"], profile).skipEntra).toBe(true);
  expect(parseDeployment(["--config", "p.json"], profile).skipEntra).toBe(false);
});

const IMAGE = { tag: "v5.4.0" } as const;

test("--build: local by default, none for the release workflow, nothing else", () => {
  expect(parseDeployment(["--config", "p.json"], profile).build).toBe("local");
  expect(parseDeployment(["--config", "p.json", "--build", "none"], profile).build).toBe("none");
  expect(() => parseDeployment(["--config", "p.json", "--build", "acr"], profile)).toThrow("--build must be local");
});

test("an image in the registry is used: no build, also with --build none or no Docker", () => {
  for (const mode of ["local", "none"] as const) {
    for (const buildx of [true, false]) {
      expect(imagePlan({ ...IMAGE, mode, present: true, buildx })).toEqual({ kind: "present" });
    }
  }
});

test("a missing image is built here with Docker buildx, as the release workflow builds it", () => {
  expect(imagePlan({ ...IMAGE, mode: "local", present: false, buildx: true })).toEqual({
    kind: "build",
    build: [
      "buildx", "build", "--platform", "linux/amd64", "--file", "images/orchestra/Dockerfile",
      "--tag", "ghcr.io/nquandt/orchestra-control:v5.4.0", "--provenance=false", "--sbom=false", "--push", ".",
    ],
  });
});

test("the local build matches the release workflow's build-push-action", async () => {
  const workflow = await Bun.file(new URL("../.github/workflows/release.yml", import.meta.url)).text();
  const args = buildxArgs("v5.4.0");
  const value = (flag: string) => args[args.indexOf(flag) + 1];
  expect(workflow).toContain(`file: ${value("--file")}`);
  expect(workflow).toContain(`platforms: ${value("--platform")}`);
  expect(workflow).toContain("context: .");
  expect(workflow).toContain("provenance: false");
  expect(workflow).toContain("sbom: false");
  expect(workflow).toContain("tags: ghcr.io/nquandt/orchestra-control:${{ env.TAG }}");
  expect(workflow).toContain("registry: ghcr.io");
  expect(workflow).toContain('--skip-entra --build none');
});

test("without Docker buildx, a missing image is an error that names the release workflow and Docker", () => {
  const plan = imagePlan({ ...IMAGE, mode: "local", present: false, buildx: false });
  expect(plan.kind).toBe("error");
  const message = plan.kind === "error" ? plan.message : "";
  expect(message).toContain("ghcr.io/nquandt/orchestra-control:v5.4.0 is not in GHCR");
  expect(message).toContain("gh workflow run release.yml --ref v5.4.0 -f tag=v5.4.0");
  expect(message).toContain("install Docker");
  // A git short SHA is not a release: the message gives the form of the command.
  const sha = imagePlan({ ...IMAGE, tag: "abc1234", mode: "local", present: false, buildx: false });
  expect(sha.kind === "error" && sha.message).toContain("gh workflow run release.yml --ref v<version> -f tag=v<version>");
});

test("--build none never builds: a missing image is an error, also with Docker", () => {
  const plan = imagePlan({ ...IMAGE, mode: "none", present: false, buildx: true });
  expect(plan.kind).toBe("error");
  expect(plan.kind === "error" && plan.message).toContain("gh workflow run release.yml --ref v5.4.0 -f tag=v5.4.0");
});

test("no path runs az acr build (an ACR Task, billed) and no path uses an Azure registry", async () => {
  for (const mode of ["local", "none"] as const) {
    for (const present of [true, false]) {
      for (const buildx of [true, false]) {
        const plan = imagePlan({ ...IMAGE, mode, present, buildx });
        if (plan.kind === "build") {
          expect(plan.build.slice(0, 2)).toEqual(["buildx", "build"]);
          expect(plan.build).not.toContain("acr");
        }
      }
    }
  }
  // Neither the script nor the release workflow runs an az acr command or names an Azure registry (comments may say "az acr build").
  const source = await Bun.file(new URL("../scripts/deploy-orchestra.ts", import.meta.url)).text();
  const workflow = await Bun.file(new URL("../.github/workflows/release.yml", import.meta.url)).text();
  for (const text of [source, workflow]) {
    expect(text).not.toMatch(/["']acr["']\s*,\s*["']build["']/);
    expect(text).not.toMatch(/\["acr"|"acr",|azurecr\.io|AcrPull|az acr login|az acr repository/);
  }
});

// A profile without store: the deployment and the app spec are the same as before the sqliteless store. The fixture was
// written by the deploy of 5.7.0 (before this change), for a minimal profile and one with every field.
test("without store the deploy is unchanged: the deployment and the spec equal the baseline", () => {
  const { ids: baseIds, status } = fileStoreBaseline;
  for (const name of ["minimal", "full"] as const) {
    const before = fileStoreBaseline[name];
    const d = parseDeployment(["--config", "p.json"], JSON.stringify(before.profile));
    expect(JSON.parse(JSON.stringify(d))).toEqual(before.deployment);
    expect("storeUrl" in d).toBe(false);
    expect(dbTokenFromEnv(d, { ORCHESTRA_DB_TOKEN: "ignored" })).toBeNull();
    // Byte for byte: the spec file that the deploy writes.
    expect(JSON.stringify(appSpec(d, baseIds))).toBe(JSON.stringify(before.spec));
    expect(JSON.stringify(appSpec(d, baseIds, status))).toBe(JSON.stringify(before.specWithStatus));
    expect(JSON.stringify(appSpec(d, baseIds, status, null))).toBe(JSON.stringify(before.specWithStatus));
  }
});

const DB_URL = "https://sqliteless.example.test/orchestra/";
const withStore = (store: unknown, argv: string[] = []) =>
  parseDeployment(["--config", "p.json", ...argv], JSON.stringify({ ...JSON.parse(profile), store }));

test("the profile field store.url selects sqliteless; it is checked before any Azure call", () => {
  expect(withStore({ url: DB_URL })).toMatchObject({ store: "sqliteless", storeUrl: DB_URL });
  expect(withStore("sqlite")).toMatchObject({ store: "sqlite" });
  expect("storeUrl" in withStore("sqlite")).toBe(false);
  // The flag wins over the profile, as for every field: --store sqlite deploys the file store.
  const flag = withStore({ url: DB_URL }, ["--store", "sqlite"]);
  expect(flag.store).toBe("sqlite");
  expect("storeUrl" in flag).toBe(false);
  expect(() => parseDeployment(["--config", "p.json", "--store", "sqliteless"], profile)).toThrow("store must be sqlite");
  expect(() => withStore({ url: "http://sqliteless.example.test/orchestra/" })).toThrow("HTTPS");
  expect(() => withStore({ url: "https://sqliteless.example.test/orchestra" })).toThrow('ends with "/"');
  expect(() => withStore({ url: "https://sqliteless.example.test/" })).toThrow('ends with "/"');
  expect(() => withStore({ url: "https://sqliteless.example.test" })).toThrow('ends with "/"');
  expect(() => withStore({ url: `${DB_URL}?x=1` })).toThrow("without credentials, query, or fragment");
  expect(() => withStore({ url: "https://u:p@sqliteless.example.test/orchestra/" })).toThrow("without credentials");
  expect(() => withStore({ url: "not a url" })).toThrow("store.url must be the HTTPS URL");
  expect(() => withStore({})).toThrow("store.url must be the HTTPS URL");
  expect(() => withStore({ url: DB_URL, token: "never" })).toThrow("ORCHESTRA_DB_TOKEN");
  expect(() => withStore({ url: DB_URL, authToken: "never" })).toThrow("not in the profile");
  expect(() => withStore({ url: DB_URL, region: "x" })).toThrow('store has an unknown field "region"');
  expect(() => withStore([DB_URL])).toThrow("store must be");
  expect(() => withStore("postgres")).toThrow(POSTGRES_REMOVED);
});

test("the token of the sqliteless store comes from ORCHESTRA_DB_TOKEN, never from the profile", () => {
  const d = withStore({ url: DB_URL });
  expect(dbTokenFromEnv(d, { ORCHESTRA_DB_TOKEN: " tok-123 " })).toBe("tok-123");
  expect(() => dbTokenFromEnv(d, {})).toThrow("the environment variable ORCHESTRA_DB_TOKEN is missing or empty");
  expect(() => dbTokenFromEnv(d, { ORCHESTRA_DB_TOKEN: "  " })).toThrow("ORCHESTRA_DB_TOKEN");
  expect(() => appSpec(d, ids)).toThrow("needs store.url and the token");
});

test("the spec with sqliteless: the token is a secret, no part of the file store, the old disk is taken off", () => {
  const token = "sqliteless-token-value";
  const d = withStore({ url: DB_URL });
  const spec = appSpec(d, ids, null, token);
  expect(spec.properties.configuration.secrets).toEqual([{ name: "orchestra-db-token", value: token }]);
  const env = envOf(spec);
  expect(env).toEqual(expect.arrayContaining([
    { name: "ORCHESTRA_DB_URL", value: DB_URL },
    { name: "ORCHESTRA_DB_TOKEN", secretRef: "orchestra-db-token" },
    { name: "AZURE_CLIENT_ID", value: "client" },
  ]));
  // The token is only in the secret, never as a plain value.
  expect(env.some((item) => "value" in item && item.value === token)).toBe(false);
  // Nothing of the file store: no file, no replica or Litestream variables, no archive container, no disk.
  const names = env.map((item) => item.name);
  for (const name of ["ORCHESTRA_DB", "ORCHESTRA_ARCHIVE_CONTAINER", "LITESTREAM_REPLICA_URL"]) expect(names).not.toContain(name);
  expect(names.filter((name) => name.startsWith("ORCHESTRA_REPLICA_") || name.startsWith("LITESTREAM_"))).toEqual([]);
  expect(JSON.stringify(spec)).not.toContain(resourceNames(d).storage);
  // `az containerapp update --yaml` sends the containers and the volumes of the spec as they are (lists are replaced,
  // not merged): the empty lists take the EmptyDir disk of the file store off an app that had it.
  expect(spec.properties.template.containers).toHaveLength(1);
  expect(spec.properties.template.containers[0]!.volumeMounts).toEqual([]);
  expect(spec.properties.template.volumes).toEqual([]);
  // The rest as with the file store (the scale is written down in the change, not changed).
  const file = appSpec(parseDeployment(["--config", "p.json"], profile), ids);
  expect(spec.properties.template.scale).toEqual(file.properties.template.scale);
  expect(spec.properties.configuration.activeRevisionsMode).toBe("Single");
  expect(spec.properties.template.containers[0]!.probes).toEqual(file.properties.template.containers[0]!.probes);

  // With the platform status: both secrets; the dry run shows neither value.
  const status = { key: "ab".repeat(32), dashboardIds: "cd".repeat(32) };
  const both = appSpec(d, ids, status, token);
  expect(both.properties.configuration.secrets.map((secret) => secret.name)).toEqual(["orchestra-db-token", "platform-status-key"]);
  const shown = JSON.stringify(redactSpec(both));
  expect(shown).not.toContain(token);
  expect(shown).not.toContain(status.key);
  expect(shown).toContain(DB_URL);
});
