import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { mapJobEventToHarnessEvent } from "./remote-session.js";
import type { HarnessEvent } from "@orchestra/harness";

/**
 * The `default: return null` trap.
 *
 * `mapJobEventToHarnessEvent` ends in `default: return null`, so a harness event type
 * that is not in its case list is silently dropped **at the client** — it is emitted by
 * the worker, persisted to `JobEvents`, replayed on attach, and never rendered. Nothing
 * on the emitting side notices, which is why this test reads the type union from
 * `types.ts` rather than restating it: a new event type added there and forgotten here
 * fails this test instead of shipping as an invisible feature.
 */

const HARNESS_TYPES_PATH = join(
  import.meta.dir,
  "..", "..", "..",
  "Orchestra.Harness", "src", "types.ts",
);

/** Pull every `type: "..."` literal out of the HarnessEvent union. */
function declaredHarnessEventTypes(): string[] {
  const source = readFileSync(HARNESS_TYPES_PATH, "utf8");
  const union = source.slice(
    source.indexOf("export type HarnessEvent"),
    source.indexOf("/**", source.indexOf("export type HarnessEvent")),
  );
  // Anchored to a union member (`| { type: "..."`), not to any `type:` in the file —
  // otherwise nested discriminators like the `text_delta` inside `message_update` are
  // mistaken for top-level event types.
  return [...union.matchAll(/^\s*\|\s*\{\s*type:\s*"([^"]+)"/gm)].map((m) => m[1]);
}

/**
 * Types that are deliberately not passed through, with the reason each one is not a
 * gap. The list is short and explicit so that "we chose not to render this" cannot be
 * confused with "we forgot this".
 */
const DELIBERATELY_NOT_MAPPED = new Map<string, string>([
  [
    "harness.started",
    "arrives at the client as the worker.started wrapper, which the mapper translates",
  ],
  ["harness.error", "arrives as worker.error"],
  ["harness.auto_continue", "arrives as worker.auto_continue"],
  ["harness.prompt_timeout", "arrives as worker.prompt_timeout"],
  ["harness.rate_limited", "arrives as worker.rate_limited"],
  ["harness.stopped", "session lifecycle, rendered from job status rather than the transcript"],
  ["agent.memory_snapshot", "internal context bookkeeping; nothing in the transcript renders it"],
]);

describe("mapJobEventToHarnessEvent pass-through", () => {
  test("every HarnessEvent type is either mapped or explicitly exempted", () => {
    const declared = declaredHarnessEventTypes();
    // Guard against the union parser silently matching nothing and the test passing
    // vacuously — which would leave the trap wide open while looking green.
    expect(declared.length).toBeGreaterThan(15);

    const dropped: string[] = [];
    for (const type of declared) {
      if (DELIBERATELY_NOT_MAPPED.has(type)) continue;
      const mapped = mapJobEventToHarnessEvent({ type });
      if (mapped === null) dropped.push(type);
    }

    expect(dropped).toEqual([]);
  });

  test("harness.plan survives the round trip with its entries intact", () => {
    // Emit → SQL (JSON) → replay → map. This is the shape the browser receives.
    const emitted: HarnessEvent = {
      type: "harness.plan",
      turnId: 3,
      entries: [
        { content: "Read the harness", priority: "high", status: "completed" },
        { content: "Write the adapter", priority: "medium", status: "in_progress" },
      ],
      timestamp: 1_700_000_000_000,
    };

    const persisted = JSON.parse(JSON.stringify(emitted)) as Record<string, unknown>;
    const mapped = mapJobEventToHarnessEvent(persisted);

    expect(mapped).not.toBeNull();
    expect(mapped!.type).toBe("harness.plan");
    expect(mapped!.type === "harness.plan" && mapped!.entries).toHaveLength(2);
    expect(mapped!.type === "harness.plan" && mapped!.entries[0].content).toBe("Read the harness");
  });

  test("harness.mode_changed survives the round trip", () => {
    const mapped = mapJobEventToHarnessEvent(
      JSON.parse(JSON.stringify({ type: "harness.mode_changed", mode: "plan", timestamp: 1 })),
    );
    expect(mapped).not.toBeNull();
    expect(mapped!.type === "harness.mode_changed" && mapped!.mode).toBe("plan");
  });

  test("an unknown type is still dropped — the trap exists, this is not a wildcard", () => {
    expect(mapJobEventToHarnessEvent({ type: "harness.something_invented" })).toBeNull();
  });
});
