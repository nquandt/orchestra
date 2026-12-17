// The HTTP API, the sign-in modes and the settings of orchestra-control.
import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import { API_VERSION, createApp, REQUIRES, VERSION } from "../src/app.ts";
import { AuthError, DevAuth, EntraAuth } from "../src/auth.ts";
import { ConfigError, parseSettings, POSTGRES_UNSUPPORTED, POSTGRES_VARIABLES } from "../src/config.ts";
import { createServer, type Server } from "node:net";
import { LibsqlDb } from "../src/db-libsql.ts";
import { openTestDb } from "./test-db.ts";
import { migrate } from "../src/schema.ts";
import { OrchestraStore } from "../src/store.ts";

async function app(webDir: string | null = null) {
  const db = openTestDb();
  await migrate(db);
  const store = new OrchestraStore(db);
  const handle = createApp({ store, auth: new DevAuth(), webConfig: { mode: "dev" }, webDir });
  const call = async (method: string, path: string, who?: string, body?: unknown) => {
    const headers: Record<string, string> = {};
    if (who) headers.authorization = `Bearer dev:${who}`;
    if (body !== undefined) headers["content-type"] = "application/json";
    const response = await handle(new Request(`http://localhost${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }));
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : null, headers: response.headers };
  };
  return { call, db, store };
}

describe("orchestra-control HTTP", () => {
  test("healthz says the database is ok, and 503 when it is not", async () => {
    const { call, db } = await app();
    expect(await call("GET", "/healthz")).toMatchObject({ status: 200, body: { ok: true, db: "ok" } });
    await db.close();
    expect(await call("GET", "/healthz")).toMatchObject({ status: 503, body: { ok: false, db: "error" } });
  });

  test("on the sqliteless store, a write that meets a reset connection or a 502/503 of the gateway answers 503 with Retry-After", async () => {
    // A server that resets each connection when the request comes, and a gateway that answers with a status.
    const reset: Server = createServer((socket) => socket.on("data", () => socket.resetAndDestroy()));
    await new Promise<void>((resolve) => reset.listen(0, "127.0.0.1", resolve));
    const resetPort = (reset.address() as { port: number }).port;
    const gateway = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: (request) => {
        const status = Number(new URL(request.url).pathname.split("/")[1]);
        return status === 503 ? Response.json({ error: "draining" }, { status }) : new Response("upstream failed", { status });
      },
    });
    const write = async (url: string) => {
      const db = LibsqlDb.open({ url });
      const handle = createApp({ store: new OrchestraStore(db), auth: new DevAuth(), webConfig: { mode: "dev" } });
      try {
        // A write: the request records the person (touchUser), then creates the project.
        return await handle(new Request("http://localhost/v1/projects", {
          method: "POST",
          headers: { authorization: "Bearer dev:alice", "content-type": "application/json" },
          body: JSON.stringify({ name: "Shop", clientProjectId: "c1" }),
        }));
      } finally {
        await db.close();
      }
    };
    try {
      for (const url of [`http://127.0.0.1:${resetPort}/app/`, `http://127.0.0.1:${gateway.port}/502/`, `http://127.0.0.1:${gateway.port}/503/`]) {
        const response = await write(url);
        expect({ url, status: response.status }).toEqual({ url, status: 503 });
        expect(response.headers.get("retry-after")).toBe("1");
        expect(await response.json()).toMatchObject({ error: { code: "unavailable" } });
      }
      // Any other answer of the server is not a short absence: no 503.
      expect((await write(`http://127.0.0.1:${gateway.port}/500/`)).status).toBe(500);
    } finally {
      reset.close();
      await gateway.stop(true);
    }
  });

  test("GET /v1/version needs no sign-in: the root package.json version, the API version and what it needs", async () => {
    const { call } = await app();
    const { version } = JSON.parse(await Bun.file(new URL("../../../package.json", import.meta.url)).text()) as { version: string };
    expect(await call("GET", "/v1/version")).toMatchObject({
      status: 200,
      body: { version, api: 1, requires: { sand: { version: ">=0.32.0", api: 1 } } },
    });
  });

  test("the newest row of the README Compatibility table agrees with GET /v1/version", async () => {
    const readme = await Bun.file(new URL("../../../README.md", import.meta.url)).text();
    const table = readme.split("## Compatibility")[1]!.split("\n\n")[1]!;
    const rows = table.split("\n").filter((line) => line.startsWith("| ") && !line.startsWith("| Orchestra |"));
    const [orchestra, api, sand, sandApi] = rows.at(-1)!.split("|").slice(1, 5).map((cell) => cell.trim());
    // Before a release the newest row is "next (Unreleased)"; the release names it with its minor version.
    const [major, minor] = VERSION.split(".");
    expect(["next (Unreleased)", `${major}.${minor}.x`]).toContain(orchestra!);
    expect(api).toBe(String(API_VERSION));
    expect(sand).toBe(`${REQUIRES.sand.version.replace(/^>=/, "")} or later`);
    expect(sandApi).toBe(String(REQUIRES.sand.api));
  });

  test("config is open; the API needs a bearer token", async () => {
    const { call } = await app();
    expect((await call("GET", "/v1/config")).body.auth).toEqual({ mode: "dev" });
    expect((await call("GET", "/v1/projects")).status).toBe(401);
    expect((await call("GET", "/v1/me", "bad id")).status).toBe(401);
    expect((await call("GET", "/v1/me", "alice")).body).toEqual({ id: "alice", login: "alice@dev.local", tenant: "dev" });
    const afterSignIn = await call("GET", "/v1/projects", "alice");
    expect(afterSignIn.body.items).toMatchObject([{ name: "Workspace", kind: "workspace", role: "owner" }]);
    await call("GET", "/v1/me", "alice");
    expect((await call("GET", "/v1/projects", "alice")).body.items).toHaveLength(1);
    expect((await call("GET", "/v1/nothing", "alice")).status).toBe(404);
    expect((await call("DELETE", "/v1/projects", "alice")).status).toBe(405);
  });



  test("tracking mode and preferences over HTTP", async () => {
    const { call } = await app();
    const created = await call("POST", "/v1/projects", "alice", { name: "Modes", clientProjectId: "modes" });
    expect(created.body.trackingMode).toBe("simple");
    const id = created.body.id as string;
    const path = `/v1/projects/${id}/settings/tracking-mode`;
    expect((await call("PUT", path, "alice", { trackingMode: "board" })).status).toBe(400);
    expect((await call("PUT", path, "alice", { trackingMode: "workflow", extra: 1 })).status).toBe(400);
    expect((await call("PUT", path, "bob", { trackingMode: "workflow" })).status).toBe(404);
    expect(await call("PUT", path, "alice", { trackingMode: "workflow" })).toMatchObject({ status: 200, body: { trackingMode: "workflow", version: 2 } });
    expect((await call("GET", `/v1/projects/${id}`, "alice")).body.trackingMode).toBe("workflow");

    expect(await call("GET", "/v1/me/preferences", "alice")).toMatchObject({ status: 200, body: { defaults: {}, projects: {} } });
    expect((await call("PUT", "/v1/me/preferences", "alice", { values: { workView: "grid" } })).status).toBe(400);
    expect((await call("PUT", "/v1/me/preferences", "alice", { values: { unknown: 1 } })).status).toBe(400);
    expect((await call("PUT", "/v1/me/preferences", "bob", { projectId: id, values: { workView: "board" } })).status).toBe(404);
    expect(await call("PUT", "/v1/me/preferences", "alice", { projectId: id, values: { workView: "board", showCancelled: true } })).toMatchObject({
      status: 200, body: { defaults: {}, projects: { [id]: { workView: "board", showCancelled: true } } },
    });
    expect((await call("PUT", "/v1/me/preferences", "alice", { projectId: null, values: { threadDetail: "verbose" } })).body.defaults).toEqual({ threadDetail: "verbose" });
    expect((await call("GET", "/v1/me/preferences", "bob")).body).toEqual({ defaults: {}, projects: {} });
  });

  test("the focusRings preference: the contract lists it, so the server keeps it; a value outside the list is refused", async () => {
    const { call } = await app();
    expect((await call("PUT", "/v1/me/preferences", "alice", { values: { focusRings: "loud" } })).status).toBe(400);
    expect(await call("PUT", "/v1/me/preferences", "alice", { values: { focusRings: "strong" } })).toMatchObject({
      status: 200, body: { defaults: { focusRings: "strong" } },
    });
    expect((await call("GET", "/v1/me/preferences", "alice")).body.defaults).toEqual({ focusRings: "strong" });
    expect((await call("PUT", "/v1/me/preferences", "alice", { values: { focusRings: null } })).body.defaults).toEqual({});
  });

  test("project keys and unique shared names over HTTP: 409 key_taken and name_taken", async () => {
    const { call } = await app();
    const created = await call("POST", "/v1/projects", "alice", { name: "Warehouse Management", clientProjectId: "w1" });
    expect(created).toMatchObject({ status: 201, body: { key: "warehouse-management", kind: "project" } });
    // The same client project id again: the same project, not a 409.
    expect(await call("POST", "/v1/projects", "alice", { name: "Warehouse Management", clientProjectId: "w1" }))
      .toMatchObject({ status: 200, body: { id: created.body.id, key: "warehouse-management" } });
    expect(await call("POST", "/v1/projects", "bob", { name: "warehouse management" }))
      .toMatchObject({ status: 409, body: { error: { code: "name_taken" } } });
    expect(await call("POST", "/v1/projects", "bob", { name: "Stock", key: "warehouse-management" }))
      .toMatchObject({ status: 409, body: { error: { code: "key_taken" } } });
    expect(await call("POST", "/v1/projects", "bob", { name: "Stock", key: "Bad Key" }))
      .toMatchObject({ status: 400, body: { error: { code: "invalid_input" } } });
    const stock = await call("POST", "/v1/projects", "bob", { name: "Stock", key: "stock-2" });
    expect(stock).toMatchObject({ status: 201, body: { key: "stock-2" } });
    expect(await call("PATCH", `/v1/projects/${stock.body.id}`, "bob", { name: "WAREHOUSE MANAGEMENT" }))
      .toMatchObject({ status: 409, body: { error: { code: "name_taken" } } });
    expect(await call("PATCH", `/v1/projects/${stock.body.id}`, "bob", { name: "Stock room" }))
      .toMatchObject({ status: 200, body: { name: "Stock room", key: "stock-2" } });
    // The sign-in makes the workspace: it has no key.
    await call("GET", "/v1/me", "bob");
    expect((await call("GET", "/v1/projects", "bob")).body.items.map((p: { kind: string; key: string | null }) => [p.kind, p.key]))
      .toEqual([["workspace", null], ["project", "stock-2"]]);
  });

  test("the project flow and the owner-scoped rights over HTTP", async () => {
    const { call } = await app();
    const created = await call("POST", "/v1/projects", "alice", { name: "Shop", clientProjectId: "c1" });
    expect(created.status).toBe(201);
    const id = created.body.id as string;
    expect((await call("POST", "/v1/projects", "alice", { name: "Shop", clientProjectId: "c1" })).status).toBe(200);
    expect((await call("POST", "/v1/projects", "alice", { name: "Shop", extra: 1 })).status).toBe(400);
    expect((await call("POST", "/v1/projects", "alice", { name: "token ghp_abcdefghijklmnopqrstuvwxyz1234" })).body.error.code).toBe("secret_detected");

    // Bob signs in once, so the owner can add him by login.
    await call("GET", "/v1/me", "bob");
    expect((await call("GET", `/v1/projects/${id}`, "bob")).status).toBe(404);
    const added = await call("PUT", `/v1/projects/${id}/members/bob%40dev.local`, "alice", { role: "viewer" });
    expect(added).toMatchObject({ status: 200, body: { userId: "bob", role: "viewer", login: "bob@dev.local" } });
    const bobProjects = await call("GET", "/v1/projects", "bob");
    expect(bobProjects.body.items.map((p: { kind: string }) => p.kind)).toEqual(["workspace", "project"]);
    expect(bobProjects.body.items[1].id).toBe(id);
    expect((await call("PATCH", `/v1/projects/${id}`, "bob", { name: "Mine" })).status).toBe(403);
    // A viewer cannot look up who signed in: the right is checked first.
    expect((await call("PUT", `/v1/projects/${id}/members/nobody%40dev.local`, "bob", { role: "viewer" })).status).toBe(403);
    expect((await call("PUT", `/v1/projects/${id}/members/nobody%40dev.local`, "alice", { role: "viewer" })).status).toBe(404);
    expect((await call("PUT", `/v1/projects/${id}/members/carol`, "alice", { role: "boss" })).status).toBe(400);

    expect((await call("PATCH", `/v1/projects/${id}`, "alice", { name: "Shop 2" })).body).toMatchObject({ name: "Shop 2", version: 2 });
    expect((await call("PUT", `/v1/projects/${id}/members/alice`, "alice", { role: "member" })).body.error.code).toBe("last_owner");
    expect((await call("GET", `/v1/projects/${id}/members`, "bob")).body.items.length).toBe(2);
    expect((await call("DELETE", `/v1/projects/${id}/members/bob`, "alice")).status).toBe(204);
    expect((await call("GET", `/v1/projects/${id}`, "bob")).status).toBe(404);

    expect((await call("POST", `/v1/projects/${id}/archive`, "alice", {})).body.state).toBe("archived");
    expect((await call("POST", `/v1/projects/${id}/archive`, "alice", {})).body.error.code).toBe("invalid_state");
    expect((await call("GET", "/v1/projects", "alice")).body.items).toEqual([]);
    expect((await call("GET", "/v1/projects?state=archived", "alice")).body.items.length).toBe(1);
    expect((await call("GET", "/v1/projects?state=gone", "alice")).status).toBe(400);
  });

  test("the web app is served under /app/ with a fallback and no path out of its folder", async () => {
    const dir = mkdtempSync(join(tmpdir(), "orchestra-web-"));
    try {
      mkdirSync(join(dir, "assets"));
      writeFileSync(join(dir, "index.html"), "<html>orchestra</html>");
      writeFileSync(join(dir, "assets", "a.js"), "1");
      writeFileSync(join(dir, "manifest.webmanifest"), "{\"name\":\"Orchestra\"}");
      writeFileSync(join(dir, "icon.png"), "png");
      writeFileSync(join(dir, "..", "orchestra-secret.txt"), "no");
      const { call } = await app(dir);
      const page = await fetchText(dir, "/app/");
      expect(page).toMatchObject({ status: 200, text: "<html>orchestra</html>" });
      expect((await fetchText(dir, "/app/projects/x")).text).toBe("<html>orchestra</html>");
      expect((await fetchText(dir, "/app/assets/a.js")).type).toStartWith("text/javascript");
      expect(await fetchText(dir, "/app/icon.png")).toMatchObject({ status: 200, type: "image/png", text: "png" });
      const manifest = await fetchText(dir, "/app/manifest.webmanifest");
      expect(manifest).toMatchObject({ type: "application/manifest+json", cacheControl: "no-cache", text: "{\"name\":\"Orchestra\"}" });
      expect((await fetchText(dir, "/app/%2e%2e/orchestra-secret.txt")).text).not.toBe("no");
      expect((await call("GET", "/")).status).toBe(302);
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(join(dir, "..", "orchestra-secret.txt"), { force: true });
    }
  });
});

async function fetchText(webDir: string, path: string) {
  const db = openTestDb();
  await migrate(db);
  const handle = createApp({ store: new OrchestraStore(db), auth: new DevAuth(), webConfig: { mode: "dev" }, webDir });
  const response = await handle(new Request(`http://localhost${path}`));
  return { status: response.status, text: await response.text(), type: response.headers.get("content-type") ?? "", cacheControl: response.headers.get("cache-control") ?? "" };
}

describe("sign-in", () => {
  test("dev tokens", async () => {
    const auth = new DevAuth();
    expect(await auth.authenticate("dev:alice")).toEqual({ id: "alice", tenant: "dev", login: "alice@dev.local" });
    for (const token of ["alice", "dev:", "dev:a b", "dev:a/b"]) {
      expect(auth.authenticate(token)).rejects.toBeInstanceOf(AuthError);
    }
  });

  test("Entra tokens for the Orchestra audience, for admitted people only", async () => {
    const tenantId = "11111111-1111-1111-1111-111111111111";
    const clientId = "22222222-2222-2222-2222-222222222222";
    const person = "33333333-3333-3333-3333-33333333AAAA";
    const { publicKey, privateKey } = await generateKeyPair("RS256");
    const jwk = { ...(await exportJWK(publicKey)), kid: "k1", alg: "RS256" };
    const auth = new EntraAuth({ tenantId, clientId, scope: "user_impersonation" }, new Set([person.toLowerCase()]), createLocalJWKSet({ keys: [jwk] }));
    const token = (claims: Record<string, unknown>, audience = `api://${clientId}`) =>
      new SignJWT({ tid: tenantId, scp: "user_impersonation", oid: person, preferred_username: "a@example.com", ...claims })
        .setProtectedHeader({ alg: "RS256", kid: "k1" })
        .setIssuer(`https://login.microsoftonline.com/${tenantId}/v2.0`)
        .setAudience(audience)
        .setIssuedAt()
        .setExpirationTime("5m")
        .sign(privateKey);

    expect(await auth.authenticate(await token({}))).toEqual({ id: person.toLowerCase(), tenant: tenantId, login: "a@example.com" });
    expect(await auth.authenticate(await token({}, clientId))).toMatchObject({ id: person.toLowerCase() });
    await expect(auth.authenticate(await token({}, "api://sand"))).rejects.toBeInstanceOf(AuthError);
    await expect(auth.authenticate(await token({ scp: "other" }))).rejects.toBeInstanceOf(AuthError);
    await expect(auth.authenticate(await token({ tid: "44444444-4444-4444-4444-444444444444" }))).rejects.toBeInstanceOf(AuthError);
    await expect(auth.authenticate(await token({ oid: "55555555-5555-5555-5555-555555555555" }))).rejects.toThrow("not admitted");
    await expect(auth.authenticate("dev:alice")).rejects.toBeInstanceOf(AuthError);
  });
});

describe("settings", () => {
  const entra = {
    ORCHESTRA_ENTRA_TENANT_ID: "11111111-1111-1111-1111-111111111111",
    ORCHESTRA_ENTRA_CLIENT_ID: "22222222-2222-2222-2222-222222222222",
    ORCHESTRA_ALLOWED_USERS: '["33333333-3333-3333-3333-333333333333"]',
  };

  test("the dev sign-in is off by default and refused in production", () => {
    expect(() => parseSettings({})).toThrow(ConfigError);
    expect(parseSettings(entra).auth.mode).toBe("entra");
    expect(parseSettings({ ORCHESTRA_DEV_AUTH: "1" }).auth.mode).toBe("dev");
    expect(() => parseSettings({ ORCHESTRA_DEV_AUTH: "1", ORCHESTRA_PRODUCTION: "1", ORCHESTRA_DB: "x.db" })).toThrow("refused");
    expect(() => parseSettings({ ...entra, ORCHESTRA_DEV_AUTH: "true", ORCHESTRA_PRODUCTION: "true", ORCHESTRA_DB: "x.db" })).toThrow(ConfigError);
  });

  test("Agent Plane is off unless its URL and scope are both set", () => {
    expect(parseSettings({ ORCHESTRA_DEV_AUTH: "1" }).agentPlane).toBeNull();
    expect(parseSettings({ ORCHESTRA_DEV_AUTH: "1", ORCHESTRA_AGENTPLANE_URL: "https://agentplane.test/", ORCHESTRA_AGENTPLANE_SCOPE: "api://agentplane/.default" }).agentPlane)
      .toEqual({ url: "https://agentplane.test", scope: "api://agentplane/.default" });
    expect(() => parseSettings({ ORCHESTRA_DEV_AUTH: "1", ORCHESTRA_AGENTPLANE_URL: "https://agentplane.test" })).toThrow("go together");
    expect(() => parseSettings({ ORCHESTRA_DEV_AUTH: "1", ORCHESTRA_AGENTPLANE_SCOPE: "api://agentplane/.default" })).toThrow("go together");
    expect(() => parseSettings({ ORCHESTRA_DEV_AUTH: "1", ORCHESTRA_AGENTPLANE_URL: "agentplane.test", ORCHESTRA_AGENTPLANE_SCOPE: "x" })).toThrow("http(s)");
  });

  test("entra needs admitted people; production needs a database", () => {
    expect(() => parseSettings({ ...entra, ORCHESTRA_ALLOWED_USERS: "" })).toThrow(ConfigError);
    expect(() => parseSettings({ ...entra, ORCHESTRA_ALLOWED_USERS: '["nope"]' })).toThrow(ConfigError);
    expect(() => parseSettings({ ...entra, ORCHESTRA_PRODUCTION: "1" })).toThrow("needs a database");
    const settings = parseSettings(entra);
    expect(settings).toMatchObject({ port: 8090, production: false, db: { path: ":memory:", replica: null } });
    expect(settings.auth.mode === "entra" && settings.auth.webClientId).toBe(entra.ORCHESTRA_ENTRA_CLIENT_ID);
    expect(() => parseSettings({ ...entra, PORT: "x" })).toThrow(ConfigError);
  });

  test("a variable of the removed PostgreSQL store stops the start; it is not ignored", () => {
    for (const name of POSTGRES_VARIABLES) {
      expect(() => parseSettings({ ...entra, ORCHESTRA_DB: "/data/orchestra.db", [name]: "x" })).toThrow(ConfigError);
      expect(() => parseSettings({ ...entra, ORCHESTRA_DB: "/data/orchestra.db", [name]: "x" })).toThrow(`${POSTGRES_UNSUPPORTED} Unset ${name};`);
    }
    expect(() => parseSettings({
      ...entra, ORCHESTRA_PRODUCTION: "1", ORCHESTRA_DB_HOST: "h", ORCHESTRA_DB_USER: "u", ORCHESTRA_DB_PASSWORD: "p", ORCHESTRA_DB_NAME: "d",
    })).toThrow("Unset ORCHESTRA_DB_HOST, ORCHESTRA_DB_USER, ORCHESTRA_DB_PASSWORD, ORCHESTRA_DB_NAME;");
    // An empty value is not set (as the other variables).
    expect(parseSettings({ ...entra, ORCHESTRA_DB_HOST: "" }).db).toEqual({ path: ":memory:", replica: null });
  });

  test("ORCHESTRA_DB_URL selects the sqliteless store; it replaces the file, and production needs its token", () => {
    const url = "https://db.example.test/app/";
    expect(parseSettings({ ...entra, ORCHESTRA_DB_URL: url }).db).toEqual({ path: ":memory:", replica: null, remote: { url } });
    expect(parseSettings({ ...entra, ORCHESTRA_PRODUCTION: "1", ORCHESTRA_DB_URL: url, ORCHESTRA_DB_TOKEN: "t" }).db.remote)
      .toEqual({ url, authToken: "t" });
    expect(() => parseSettings({ ...entra, ORCHESTRA_PRODUCTION: "1", ORCHESTRA_DB_URL: url })).toThrow("needs ORCHESTRA_DB_TOKEN");
    expect(() => parseSettings({ ...entra, ORCHESTRA_DB_URL: url, ORCHESTRA_DB: "/data/orchestra.db" })).toThrow("unset them");
    expect(() => parseSettings({ ...entra, ORCHESTRA_DB_URL: "file:/data/orchestra.db" })).toThrow("HTTP(S) URL");
  });

  test("the store of a deploy: a SQLite file with its copy in Blob Storage", () => {
    const deployed = parseSettings({ ...entra, ORCHESTRA_PRODUCTION: "1", ORCHESTRA_DB: "/data/orchestra.db", ORCHESTRA_REPLICA_ACCOUNT: "st1" });
    expect(deployed.db).toEqual({
      path: "/data/orchestra.db", replica: { account: "st1", container: "sqlite", path: "orchestra" },
    });
    const tuned = parseSettings({
      ...entra, ORCHESTRA_DB: "/d/o.db", ORCHESTRA_REPLICA_ACCOUNT: "st1", ORCHESTRA_REPLICA_CONTAINER: "c",
      ORCHESTRA_REPLICA_PATH: "p", ORCHESTRA_REPLICA_SYNC_INTERVAL: "10s", ORCHESTRA_REPLICA_ENDPOINT: "http://127.0.0.1:10000/devstoreaccount1",
    });
    expect(tuned.db).toEqual({
      path: "/d/o.db",
      replica: { account: "st1", container: "c", path: "p", syncInterval: "10s", endpoint: "http://127.0.0.1:10000/devstoreaccount1" },
    });
    expect(() => parseSettings({ ...entra, ORCHESTRA_REPLICA_ACCOUNT: "st1" })).toThrow("needs ORCHESTRA_DB");
    expect(parseSettings(entra).db).toEqual({ path: ":memory:", replica: null });
  });
});
