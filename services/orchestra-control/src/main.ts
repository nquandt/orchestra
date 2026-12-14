#!/usr/bin/env bun
/**
 * The entry point of orchestra-control. The settings are in config.ts.
 *
 *   ORCHESTRA_DEV_AUTH=1 ORCHESTRA_DB=.orchestra/dev.db bun services/orchestra-control/src/main.ts
 */
import { existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { createApp, VERSION } from "./app.ts";
import { DevAuth, EntraAuth, SandRelayAuth, type Authenticator } from "./auth.ts";
import { ConfigError, parseSettings, type Settings } from "./config.ts";
import type { Database } from "bun:sqlite";
import { BlobLock, Handoff, LitestreamReplica } from "@orchestra/handoff";
import { openSqliteFile, PostgresDb, SqliteDb, type Db } from "./db.ts";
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
  /** With a replica (a deploy with the default store): the one-writer sequence of @orchestra/handoff. */
  handoff?: Handoff<Database>;
}

/**
 * Open the store. With a replica the schema runs only on the writer, when it gets the lease (openWriter), as in sand's
 * control plane (sand: src/control/serve.ts); else `migrate` runs here.
 */
export async function openDb(settings: Settings["db"]): Promise<OpenedDb> {
  if (settings.kind === "postgres") {
    const { host: hostname, port, user: username, password, database } = settings;
    const db = PostgresDb.open({ hostname, port, username, password, database, tls: true, max: 5 });
    await migrate(db);
    return { db };
  }
  if (settings.path !== ":memory:") mkdirSync(dirname(settings.path), { recursive: true });
  if (!settings.replica) {
    const db = SqliteDb.open(settings.path);
    await migrate(db);
    return { db };
  }
  const handoff = new Handoff<Database>({
    lock: new BlobLock(settings.replica),
    replica: new LitestreamReplica(settings.replica),
    path: settings.path,
    // Only the writer runs this, so only one process makes or changes the tables.
    openWriter: (path) => {
      const file = openSqliteFile(path);
      migrateSqlite(file);
      return file;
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
  const sandApi = settings.sand.url && settings.sand.scope
    ? new HttpSandApi({
        baseUrl: settings.sand.url,
        tokenProvider: new CredentialTokenProvider(
          settings.sand.clientSecret && settings.sand.tenantId && settings.sand.clientId
            ? new ClientSecretCredential(settings.sand.tenantId, settings.sand.clientId, settings.sand.clientSecret)
            : new ManagedIdentityCredential(settings.sand.managedIdentityClientId ? { clientId: settings.sand.managedIdentityClientId } : {}),
          settings.sand.scope,
        ),
      })
    : null;
  const leads = new LeadStore(store, work, sandApi, { backend: settings.sand.backend, harness: settings.sand.harness, agentTools: settings.relay !== null });
  const dispatch = new DispatchStore(store, work, sandApi, { backend: settings.sand.backend, harness: settings.sand.harness }, leads);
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
    store, work, dispatch, lead: leads, sand: sandApi, auth, webConfig, sandWebConfig, webDir: settings.webDir, ready, log: (line) => console.error(line), relay,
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
  if (settings.db.kind === "sqlite" && settings.db.path === ":memory:") console.warn("orchestra-control: the database is in memory; it is lost at exit");
  console.log(`orchestra-control ${VERSION} on http://localhost:${server.port} (database: ${handoff ? "sqlite, copy in Blob Storage" : settings.db.kind}, sign-in: ${auth.mode})`);
  void waker?.start();
  void reconciler.start();
  void dropStep();
  // The platform dashboard (optional; off without PLATFORM_STATUS_KEY and PLATFORM_DASHBOARD_IDS). Not awaited.
  const platformStatus = startPlatformStatus({ ping: () => store.ping(), handoff: ready || undefined });
  const stop = async () => {
    clearInterval(sweepTimer);
    clearInterval(leadTimer);
    waker?.stop();
    // The sequence of a handoff (as sand): refuse writes, do the last sync, release the lease; reads go on until the end.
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
