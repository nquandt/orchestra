/**
 * A writer in its own process, for the crash case of test/handoff-litestream.test.ts: it becomes the writer with the
 * wiring of a deploy (main.ts, openReplicatedDb) and the real `BlobLock` and `LitestreamReplica`, writes the rows of
 * argv, prints "written <epoch>", and waits until the test kills its process group (SIGKILL: no gate, no last sync, no
 * record, no release). A port of sand's test/fixtures/handoff-litestream-writer.ts.
 *
 *   bun services/orchestra-control/test/fixtures/handoff-litestream-writer.ts <endpoint> <blob path> <database file> <row>...
 */
import { BlobLock, LitestreamReplica } from "@orchestra/handoff/azure.ts";
import { openReplicatedDb } from "../../src/main.ts";

const [endpoint, path, file, ...values] = process.argv.slice(2);
const options = { account: "devstoreaccount1", container: "sqlite", path: path!, endpoint, syncInterval: "1s" };
const { db, handoff } = await openReplicatedDb(file!, {
  lock: new BlobLock(options),
  replica: new LitestreamReplica(options),
  leaseSeconds: 15,
  renewMs: 5_000,
  retryMs: 200,
  holdMs: 600_000,
  checkMs: 1_000_000,
  log: (message) => console.error(`child: ${message}`),
});
await handoff.write();
await db.exec("CREATE TABLE IF NOT EXISTS t (v TEXT)");
for (const v of values) await db.run("INSERT INTO t VALUES (?)", v);
console.log(`written ${handoff.epoch}`);
await new Promise(() => {});
