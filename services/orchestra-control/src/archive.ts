/**
 * The export-then-drop step of a table (docs/design/orchestra-6.md, section 10.3). Nothing is dropped without an export:
 *
 * 1. In one write transaction: if the migration row of the step is there, nothing to do. If the table is not there (a
 *    new store), the step is recorded with 0 rows.
 * 2. Else the rows are written as JSON lines to the archive (one blob or file for each table and version), read back,
 *    and the count of lines must be the count of rows. Then `DROP TABLE` and the migration row, in the same
 *    transaction: a failed export, a wrong count or a failed write keeps the table, and the step runs again later.
 *
 * The archive is the storage account of the store's copy (container "archive", blob `<version>/<table>.jsonl`), or a
 * folder for a local SQLite file. With no archive (a memory database, or PostgreSQL with no storage account), the table
 * is kept and the step is not recorded.
 *
 * Rollback: the image of the version before (5.0.0) makes the dropped tables again, empty (its CREATE TABLE IF NOT
 * EXISTS); it does not use them. The rows stay in the archive (CHANGELOG, 5.1.0).
 */
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Db, Tx } from "./db.ts";

/** The tables that 5.1.0 drops: unused since the offline intent channel was removed (orchestra-6.md section 10.2). */
export const DROPPED_TABLES = ["agent_intents", "lead_intents", "lead_item_receipts"] as const;

/** The version of the drop step: a part of the migration id and of the blob name. */
export const DROP_VERSION = "5.1.0";

/** Where the exported rows go. */
export interface ArchiveSink {
  /** For the log: where the rows are, for example "https://<account>.blob.core.windows.net/archive". */
  readonly where: string;
  /** Write (or write again) the text at `name`. */
  put(name: string, text: string, rows: number): Promise<void>;
  /** Read the text at `name`, or null when it is not there. */
  get(name: string): Promise<string | null>;
}

export interface DropResult {
  table: string;
  /** "dropped": exported and dropped now. "absent": no table (recorded). "done": recorded before. "kept": no archive. */
  outcome: "dropped" | "absent" | "done" | "kept";
  rows: number;
  name: string | null;
}

export const migrationId = (table: string, version = DROP_VERSION) => `${version}:drop:${table}`;
export const archiveName = (table: string, version = DROP_VERSION) => `${version}/${table}.jsonl`;

async function tableExists(tx: Tx, dialect: Db["dialect"], table: string): Promise<boolean> {
  const row = dialect === "sqlite"
    ? await tx.get("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?", table)
    : await tx.get("SELECT table_name FROM information_schema.tables WHERE table_schema = current_schema() AND table_name = ?", table);
  return row !== null;
}

const countLines = (text: string) => text.split("\n").filter((line) => line.length > 0).length;

/** Export, check and drop one table, once. Throws when the export or its check fails (the table is kept). */
export async function dropTable(db: Db, sink: ArchiveSink | null, table: string, options: { version?: string; now?: () => Date } = {}): Promise<DropResult> {
  if (!/^[a-z_]+$/.test(table)) throw new Error(`not a table name: ${table}`);
  const version = options.version ?? DROP_VERSION;
  const now = options.now ?? (() => new Date());
  const id = migrationId(table, version);
  return db.tx(async (tx) => {
    if (await tx.get("SELECT id FROM migrations WHERE id = ?", id)) return { table, outcome: "done", rows: 0, name: null };
    const record = (details: Record<string, unknown>) =>
      tx.run("INSERT INTO migrations (id, applied_at, details) VALUES (?, ?, ?)", id, now().toISOString(), JSON.stringify(details));
    if (!(await tableExists(tx, db.dialect, table))) {
      await record({ table, rows: 0, archive: null });
      return { table, outcome: "absent", rows: 0, name: null };
    }
    const rows = await tx.all(`SELECT * FROM ${table}`);
    if (!sink) return { table, outcome: "kept", rows: rows.length, name: null };
    const name = archiveName(table, version);
    const text = rows.map((row) => JSON.stringify(row)).join("\n") + (rows.length > 0 ? "\n" : "");
    await sink.put(name, text, rows.length);
    const back = await sink.get(name);
    if (back === null || countLines(back) !== rows.length) {
      throw new Error(`the archive of ${table} has ${back === null ? "no blob" : `${countLines(back)} lines`}, not ${rows.length} rows; the table is kept`);
    }
    await tx.run(`DROP TABLE ${table}`);
    await record({ table, rows: rows.length, archive: `${sink.where}/${name}` });
    return { table, outcome: "dropped", rows: rows.length, name };
  });
}

/** The 5.1.0 step for each table of DROPPED_TABLES. Stops at the first error (the next call tries again). */
export async function dropUnusedTables(db: Db, sink: ArchiveSink | null, options: { version?: string; now?: () => Date } = {}): Promise<DropResult[]> {
  const results: DropResult[] = [];
  for (const table of DROPPED_TABLES) results.push(await dropTable(db, sink, table, options));
  return results;
}

/** True when each table's step is recorded (the timer stops calling dropUnusedTables). */
export const dropComplete = (results: readonly DropResult[]) => results.every((result) => result.outcome !== "kept");

/** A folder (a local SQLite file, and the tests). */
export class FolderArchive implements ArchiveSink {
  constructor(readonly where: string) {}
  async put(name: string, text: string): Promise<void> {
    const path = join(this.where, name);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(`${path}.tmp`, text);
    await rename(`${path}.tmp`, path);
  }
  async get(name: string): Promise<string | null> {
    return readFile(join(this.where, name), "utf8").catch(() => null);
  }
}

/** A container in Azure Blob Storage. The managed identity signs in (AZURE_CLIENT_ID); no key. */
export class BlobArchive implements ArchiveSink {
  readonly where: string;
  private container: Promise<import("@azure/storage-blob").ContainerClient> | null = null;

  constructor(private readonly options: { account: string; container: string; endpoint?: string }) {
    this.where = `${options.endpoint ?? `https://${options.account}.blob.core.windows.net`}/${options.container}`;
  }

  private client() {
    this.container ??= (async () => {
      // The imports are here, as in @orchestra/handoff: a store with no archive does not load the Azure SDK.
      const { BlobServiceClient, StorageSharedKeyCredential } = await import("@azure/storage-blob");
      const url = this.options.endpoint ?? `https://${this.options.account}.blob.core.windows.net`;
      const key = process.env.LITESTREAM_AZURE_ACCOUNT_KEY;
      const service = key
        ? new BlobServiceClient(url, new StorageSharedKeyCredential(this.options.account, key))
        : new BlobServiceClient(url, new (await import("@azure/identity")).DefaultAzureCredential());
      const container = service.getContainerClient(this.options.container);
      // The deploy makes the container; this covers a deploy made before 5.1.0 and the emulator.
      await container.createIfNotExists();
      return container;
    })().catch((error) => {
      this.container = null;
      throw error;
    });
    return this.container;
  }

  async put(name: string, text: string, rows: number): Promise<void> {
    const blob = (await this.client()).getBlockBlobClient(name);
    await blob.upload(text, Buffer.byteLength(text), {
      blobHTTPHeaders: { blobContentType: "application/x-ndjson" },
      metadata: { rows: String(rows) },
    });
  }

  async get(name: string): Promise<string | null> {
    const blob = (await this.client()).getBlockBlobClient(name);
    try {
      return (await blob.downloadToBuffer()).toString("utf8");
    } catch (error) {
      if ((error as { statusCode?: number }).statusCode === 404) return null;
      throw error;
    }
  }
}
