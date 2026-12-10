// The profile parsing of the Orchestra deploy (scripts/deploy-orchestra.ts). No Azure call.
import { expect, test } from "bun:test";
import { appSpec, checkDeploymentHealth, environmentTemplate, parseDeployment, platformStatusFromEnv, postgresParameters, postgresTemplate, redactSpec, resourceNames, sandEntraCommands } from "../scripts/deploy-orchestra.ts";

const API = "22222222-2222-2222-2222-222222222222";
const USER = "33333333-3333-3333-3333-33333333AAAA";
const profile = JSON.stringify({
  subscription: "sub", resourceGroup: "orchestra-rg", registry: "orchestraacr", entraApiClientId: API, allowedUsers: [USER],
});

test("a profile with defaults, and a flag wins over the profile", () => {
  const d = parseDeployment(["--config", "p.json"], profile);
  expect(d).toMatchObject({
    subscription: "sub", resourceGroup: "orchestra-rg", registry: "orchestraacr", location: "eastus2", prefix: "orchestra",
    appName: "orchestra-control", entraApiClientId: API, entraScope: "user_impersonation", webClientId: API,
    allowedUsers: [USER.toLowerCase()], store: "sqlite", syncInterval: "1s", minReplicas: 0, imageTag: null, dryRun: false,
  });
  expect(parseDeployment(["--config", "p.json", "--resource-group", "other", "--dry-run"], profile)).toMatchObject({ resourceGroup: "other", dryRun: true });
  const names = resourceNames(d);
  expect(names).toMatchObject({ vault: "orchestra-kv", postgres: "orchestra-pg", environment: "orchestra-env", replicaContainer: "sqlite" });
  expect(names.storage).toMatch(/^orchestrast[0-9a-f]{8}$/);
  expect(resourceNames({ ...d, resourceGroup: "other" }).storage).not.toBe(names.storage);
  expect(resourceNames({ ...d, prefix: "a-very-long-orchestra-prefix-1" }).storage).toHaveLength(24);
  expect(parseDeployment(["--config", "p.json", "--store", "postgres", "--min-replicas", "1"], profile)).toMatchObject({ store: "postgres", minReplicas: 1 });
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
  expect(bad({ store: "cosmos" })).toThrow("sqlite or postgres");
  expect(bad({ syncInterval: "soon" })).toThrow("syncInterval");
  expect(bad({ registry: "sandnquandt" })).toThrow("Orchestra's own registry");
  expect(bad({ registry: "orchestra-acr" })).toThrow("Orchestra's own registry");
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
});

const ids = {
  environmentId: "/env", identityId: "/id", identityClientId: "client", tenantId: "tenant", image: "orchestraacr.azurecr.io/orchestra-control:t",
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

test("the postgres option: the password only as Key Vault references, never a value", () => {
  const d = parseDeployment(["--config", "p.json", "--store", "postgres", "--min-replicas", "1"], profile);
  expect(() => appSpec(d, ids)).toThrow("Key Vault");
  const spec = appSpec(d, { ...ids, vaultUri: "https://orchestra-kv.vault.azure.net/" });
  expect(spec.properties.configuration.secrets).toEqual([
    { name: "db-password", keyVaultUrl: "https://orchestra-kv.vault.azure.net/secrets/db-password", identity: "/id" },
  ]);
  expect(envOf(spec)).toContainEqual({ name: "ORCHESTRA_DB_PASSWORD", secretRef: "db-password" });
  expect(spec.properties.template.volumes).toEqual([]);
  expect(spec.properties.template.scale.minReplicas).toBe(1);
  const template = postgresTemplate(d);
  expect(template.parameters.administratorLoginPassword.type).toBe("securestring");
  expect(JSON.stringify(template)).toContain("[parameters('administratorLoginPassword')]");
  expect(postgresParameters("/vault").parameters.administratorLoginPassword).toEqual({
    reference: { keyVault: { id: "/vault" }, secretName: "db-password" },
  });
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

test("the registry is Orchestra's own: by default <prefix><hash> in the resource group", () => {
  const { registry, ...rest } = JSON.parse(profile) as Record<string, unknown>;
  expect(registry).toBe("orchestraacr");
  const d = parseDeployment(["--config", "p.json"], JSON.stringify(rest));
  const names = resourceNames(d);
  expect(d.registry).toBe(names.registry);
  expect(names.registry).toMatch(/^orchestra[0-9a-f]{8}$/);
  expect(names.registry.slice("orchestra".length)).toBe(names.storage.slice("orchestrast".length));
  expect(parseDeployment(["--config", "p.json", "--skip-entra"], profile).skipEntra).toBe(true);
  expect(parseDeployment(["--config", "p.json"], profile).skipEntra).toBe(false);
});
