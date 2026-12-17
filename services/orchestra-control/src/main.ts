#!/usr/bin/env bun
/**
 * The entry point of orchestra-control. The settings are in config.ts.
 *
 *   ORCHESTRA_DEV_AUTH=1 ORCHESTRA_DB=.orchestra/dev.db bun services/orchestra-control/src/main.ts
 */
import { existsSync, mkdirSync } from "node:fs";
import { HttpAgentPlaneApi } from "./agentplane.ts";
import { ProjectAgentStore } from "./project-agents.ts";
import { dirname, join } from "node:path";
import { createApp, VERSION } from "./app.ts";
import { DevAuth, EntraAuth, SandRelayAuth, type Authenticator } from "./auth.ts";
import { ConfigError, parseSettings, type Settings } from "./config.ts";
import type { Database } from "bun:sqlite";
import { BlobLock, Handoff, LitestreamReplica, type HandoffOptions } from "@orchestra/handoff";
import { openSqliteFile, SqliteDb, type Db } from "./db.ts";
import { LibsqlDb } from "./db-libsql.ts";
import { migrate, migrateSqlite } from "./schema.ts";
import { OrchestraStore } from "./store.ts";
import { WorkStore } from "./work.ts";
import { ClientSecretCredential, ManagedIdentityCredential } from "@azure/identity";
import { DispatchStore } from "./dispatch.ts";
import { CredentialTokenProvider, HttpSandApi } from "./sand.ts";
import { LeadStore } from "./lead.ts";
import { BlobArchive, dropUnusedTables, FolderArchive, type ArchiveSink } from "./archive.ts";
import { Reconciler } from "./reconcile.ts";
import { hasLiveDispatch, recordWake, Waker } from "./wake.ts";
import { startPlatformStatus } from "./platform.ts";

export interface OpenedDb {
  db: Db;
  /** With a replica (a deploy): the one-writer sequence of @orchestra/handoff. */
  handoff?: Handoff<Database>;
}

/**
 * Open the store. With a replica the schema runs only on the writer, when it gets the lease (openWriter), as in sand's
 * control plane (sand: src/control/serve.ts); else `migrate` runs here.
 */
export async function openDb(settings: Settings["db"]): Promise<OpenedDb> {
  if (settings.remote) {
    // The database service owns durability; the schema runs here as it does for a plain file.
    const db = LibsqlDb.open(settings.remote);
    await migrate(db);
    return { db };
  }
  if (settings.path !== ":memory:") mkdirSync(dirname(settings.path), { recursive: true });
  if (!settings.replica) {
    const db = SqliteDb.open(settings.path);
    await migrate(db);
    return { db };
  }
  const { acceptBehind, ...replica } = settings.replica;
  if (acceptBehind !== undefined) {
    console.warn(`orchestra-control: ORCHESTRA_DB_ACCEPT_BEHIND=${acceptBehind}: a restored copy behind the handover record ${acceptBehind} is accepted; remove the variable after this start`);
  }
  return openReplicatedDb(settings.path, {
    lock: new BlobLock(replica),
    replica: new LitestreamReplica(replica),
    ...(acceptBehind !== undefined ? { acceptBehind } : {}),
  });
}

/** A log line of the handoff with the escape variable of Orchestra (ORCHESTRA_DB_ACCEPT_BEHIND) in place of sand's. */
export function orchestraEscape(message: string): string {
  return message.replace("(Sand: SAND_DB_ACCEPT_BEHIND=", "(Orchestra: ORCHESTRA_DB_ACCEPT_BEHIND=");
}

/**
 * The store of a deploy: SQLite with the handoff (@orchestra/handoff). The writer gets the bun:sqlite `Database` of
 * openSqliteFile, thus the default write gate of the handoff (closeSqliteGate: wait for the open transaction, then
 * `PRAGMA query_only`) applies to it. `parts` gives the lease and the replica (a test gives substitutes) and other
 * options of the handoff.
 */
export async function openReplicatedDb(
  path: string,
  parts: Pick<HandoffOptions<Database>, "lock" | "replica"> & Partial<Omit<HandoffOptions<Database>, "path" | "openWriter">>,
): Promise<Required<OpenedDb>> {
  const log = parts.log ?? ((message: string) => console.log(`handoff: ${message}`));
  const handoff = new Handoff<Database>({
    ...parts,
    // The library is a copy of sand's: its BehindHandover line names sand's variable. Name the variable of Orchestra.
    log: (message) => log(orchestraEscape(message)),
    path,
    // Only the writer runs this, so only one process makes or changes the tables.
    openWriter: (file) => {
      const db = openSqliteFile(file);
      migrateSqlite(db);
      return db;
    },
  });
  await handoff.start();
  return { db: new SqliteDb({ read: () => handoff.read(), write: () => handoff.write(), close: () => handoff.close() }), handoff };
}

export function archiveFor(settings: Settings["archive"]): ArchiveSink | null {
  if (!settings) return null;
  return settings.kind === "folder" ? new FolderArchive(settings.path) : new BlobArchive(settings);
}

/**
 * The 5.1.0 step: export the unused tables to the archive, check the count, drop them (archive.ts). Returns true when
 * there is nothing more to do in this process; false after an error (the sweep timer calls it again).
 */
export async function runDropStep(db: Db, sink: ArchiveSink | null, log: (line: string) => void): Promise<boolean> {
  try {
    for (const result of await dropUnusedTables(db, sink)) {
      if (result.outcome === "dropped") log(`orchestra-control: table ${result.table}: ${result.rows} rows exported to ${sink!.where}/${result.name}, then dropped`);
      if (result.outcome === "kept") log(`orchestra-control: table ${result.table} kept (${result.rows} rows): no archive for its export`);
    }
    return true;
  } catch (error) {
    log(`orchestra-control: the export and drop of the unused tables failed; it runs again later: ${(error instanceof Error ? error.message : String(error)).slice(0, 300)}`);
    return false;
  }
}

export function authFor(settings: Settings["auth"]): Authenticator {
  return settings.mode === "dev" ? new DevAuth() : new EntraAuth(settings.entra, settings.allowedUsers);
}

if (import.meta.main) {
  const builtWeb = join(import.meta.dir, "..", "..", "..", "apps", "orchestra-web", "dist");
  let settings: Settings;
  try {
    settings = parseSettings(process.env, { webDir: existsSync(builtWeb) ? builtWeb : null });
  } catch (error) {
    if (error instanceof ConfigError) {
      console.error(`orchestra-control: ${error.message}`);
      process.exit(2);
    }
    throw error;
  }
  const { db, handoff } = await openDb(settings.db);
  const store = new OrchestraStore(db);
  const work = new WorkStore(db);
  const auth = authFor(settings.auth);
  // One service credential for Sand and Agent Plane: a client secret, else the managed identity.
  const serviceCredential = settings.sand.clientSecret && settings.sand.tenantId && settings.sand.clientId
    ? new ClientSecretCredential(settings.sand.tenantId, settings.sand.clientId, settings.sand.clientSecret)
    : new ManagedIdentityCredential(settings.sand.managedIdentityClientId ? { clientId: settings.sand.managedIdentityClientId } : {});
  const sandApi = settings.sand.url && settings.sand.scope
    ? new HttpSandApi({
        baseUrl: settings.sand.url,
        tokenProvider: new CredentialTokenProvider(serviceCredential, settings.sand.scope),
      })
    : null;
  // The team agents of projects (project-agents.ts): off unless ORCHESTRA_AGENTPLANE_URL and _SCOPE are set.
  const agentPlane = settings.agentPlane
    ? new HttpAgentPlaneApi({
        baseUrl: settings.agentPlane.url,
        tokenProvider: new CredentialTokenProvider(serviceCredential, settings.agentPlane.scope),
        log: (line) => console.error(line),
      })
    : null;
  const projectAgents = new ProjectAgentStore(db, agentPlane, undefined, (line) => console.error(line));
  const leads = new LeadStore(store, work, sandApi, { backend: settings.sand.backend, harness: settings.sand.harness, agentTools: settings.relay !== null, agents: projectAgents });
  const dispatch = new DispatchStore(store, work, sandApi, { backend: settings.sand.backend, harness: settings.sand.harness, agents: projectAgents }, leads);
  const stopEventConsumer = dispatch.startEventConsumer();
  const webConfig = settings.auth.mode === "dev"
    ? ({ mode: "dev" } as const)
    : {
        mode: "entra" as const,
        tenantId: settings.auth.entra.tenantId,
        clientId: settings.auth.webClientId,
        scope: `api://${settings.auth.entra.clientId}/${settings.auth.entra.scope}`,
      };
  const sandWebConfig = {
    apiUrl: settings.sand.url,
    webUrl: settings.sand.webUrl,
    userScope: settings.auth.mode === "entra" ? settings.sand.userScope : null,
  };
  const ready = handoff && (() => ({ ready: handoff.ready, role: handoff.role, epoch: handoff.epoch }));
  const relay = settings.relay
    ? { auth: new SandRelayAuth(settings.relay, settings.auth.mode === "entra" ? settings.auth.allowedUsers : null) }
    : null;
  // Reconcile on wake and on read (reconcile.ts): the timers below stop while the service sleeps.
  const reconciler = new Reconciler({ work, dispatch });
  // Wake Sand at the start and on a person's activity; keep it up while people use Orchestra or a run is live (wake.ts).
  const wake = settings.wake;
  const waker = wake
    ? new Waker({ ...wake, runActive: () => hasLiveDispatch(db, wake.runMs), onRound: (results, at) => recordWake(db, results, at) })
    : null;
  if (wake) {
    console.log(`orchestra-control: wake ${wake.targets.map((target) => target.name).join(" and ")}: at start, then every ${wake.intervalMs / 1000} s while active (idle after ${wake.idleMs / 1000} s)`);
  }
  const handle = createApp({
    store, work, dispatch, lead: leads, sand: sandApi, auth, webConfig, sandWebConfig, webDir: settings.webDir, ready, log: (line) => console.error(line), relay, projectAgents,
    onActivity: waker ? () => waker.activity() : undefined,
    beforeRead: () => reconciler.read(),
  });
  // The export-then-drop step of 5.1.0 (archive.ts); after an error, again at each sweep until it is done.
  const archive = archiveFor(settings.archive);
  let dropDone = false;
  const dropStep = async () => {
    if (!dropDone) dropDone = await runDropStep(db, archive, (line) => console.error(line));
  };
  const sweepTimer = setInterval(() => {
    void Promise.all([work.sweep(), dispatch.tick(), dropStep()]).catch(() => console.error("orchestra-control: sweep failed"));
  }, 60_000);
  const leadTimer = setInterval(() => {
    void leads.tick().catch(() => console.error("orchestra-control: lead tick failed"));
  }, 1_000);
  const server = Bun.serve({ port: settings.port, fetch: handle });
  if (settings.auth.mode === "dev") console.warn("orchestra-control: DEV SIGN-IN IS ON (ORCHESTRA_DEV_AUTH). For a local test only.");
  if (settings.db.path === ":memory:" && !settings.db.remote) console.warn("orchestra-control: the database is in memory; it is lost at exit");
  console.log(`orchestra-control ${VERSION} on http://localhost:${server.port} (database: ${handoff ? "sqlite, copy in Blob Storage" : settings.db.remote ? "remote sqlite (libSQL)" : "sqlite"}, sign-in: ${auth.mode})`);
  void waker?.start();
  void reconciler.start();
  void dropStep();
  // The platform dashboard (optional; off without PLATFORM_STATUS_KEY and PLATFORM_DASHBOARD_IDS). Not awaited.
  const platformStatus = startPlatformStatus({ ping: () => store.ping(), handoff: ready || undefined });
  const stop = async () => {
    clearInterval(sweepTimer);
    clearInterval(leadTimer);
    waker?.stop();
    // The sequence of a handoff (as sand): refuse writes, close the write gate, do the last sync, release the lease (not
    // after a failed last sync: the lease then ends after its time). release() does not throw for that, thus the stop
    // goes on: drain the requests, close. Reads go on until the end; a write gets 503.
    await stopEventConsumer();
    await platformStatus.close();
    await handoff?.release();
    await Promise.race([server.stop(), Bun.sleep(5000)]);
    void server.stop(true);
    await db.close();
    process.exit(0);
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}
