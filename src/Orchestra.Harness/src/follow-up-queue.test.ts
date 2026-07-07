import { describe, expect, test } from "bun:test";
import { QueueFollowUpSource } from "../src/follow-up-queue.js";

describe("QueueFollowUpSource", () => {
  test("cancel unblocks idle wait immediately", async () => {
    const source = new QueueFollowUpSource();
    const wait = source.waitForFollowUp(60_000);
    source.cancel();
    await expect(wait).resolves.toBeNull();
  });
});
