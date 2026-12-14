/**
 * A writer in its own process, for test/handoff-litestream.test.ts: it becomes the writer with the
 * wiring of a deploy (main.ts, openReplicatedDb) and the real `BlobLock` and `LitestreamReplica`, writes the rows of
 * argv, prints "written <epoch>", and waits until the test kills its process group (SIGKILL: no gate, no last sync, no
 * record, no release). A port of sand's test/fixtures/handoff-litestream-writer.ts.
 *
 * With the variable HANDOFF_STOP_ON_SIGTERM=1 it stops as main.ts does: at SIGTERM it writes the row "after-signal" (a
 * write between the signal and the write gate), prints "signalled", waits for a line on its standard input (the test
 * sends it when it saw what it waits for), then closes the handoff and ends with the exit code 0.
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
if (process.env.HANDOFF_STOP_ON_SIGTERM === "1") {
  process.once("SIGTERM", async () => {
    await db.run("INSERT INTO t VALUES (?)", "after-signal");
    console.log("signalled");
    for await (const _ of console) break;
    await handoff.close();
    process.exit(0);
  });
}
console.log(`written ${handoff.epoch}`);
await new Promise(() => {});
