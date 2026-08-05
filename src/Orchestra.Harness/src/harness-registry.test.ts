import { afterEach, describe, expect, test } from "bun:test";
import {
  defaultHarnessId,
  isInProcessHarness,
  listHarnesses,
  ORCA_ACP_HARNESS,
  ORCA_HARNESS,
  resolveHarness,
  unknownHarnessError,
} from "./harness-registry.js";

const ORIGINAL = process.env.ORCHESTRA_DEFAULT_HARNESS;

afterEach(() => {
  if (ORIGINAL === undefined) delete process.env.ORCHESTRA_DEFAULT_HARNESS;
  else process.env.ORCHESTRA_DEFAULT_HARNESS = ORIGINAL;
});

describe("harness registry", () => {
  test("a worker with no harness of its own runs ACP", () => {
    // The flip. A consumer bringing their own agent should walk a path we use every day, not one
    // kept alive by tests.
    expect(defaultHarnessId("worker")).toBe(ORCA_ACP_HARNESS.id);
    expect(resolveHarness(null, "worker")?.id).toBe(ORCA_ACP_HARNESS.id);
    expect(isInProcessHarness(null, "worker")).toBe(false);
  });

  test("the local TUI still runs in-process", () => {
    // A subprocess on a developer's machine is pure overhead, and this is also the reference
    // implementation the parity gate diffs against.
    expect(defaultHarnessId("local-tui")).toBe(ORCA_HARNESS.id);
    expect(resolveHarness(null, "local-tui")?.id).toBe(ORCA_HARNESS.id);
    expect(isInProcessHarness(undefined, "local-tui")).toBe(true);
  });

  test("NULL means 'this platform's default', not a frozen id", () => {
    // The property that let the default move without touching a single historical row. If NULL
    // ever resolved to a literal id, changing the default would need a backfill of every job
    // ever created — and the ones created before this column existed could not be backfilled at
    // all, because nobody chose anything for them.
    expect(resolveHarness("", "worker")?.id).toBe(ORCA_ACP_HARNESS.id);
    expect(resolveHarness("   ", "worker")?.id).toBe(ORCA_ACP_HARNESS.id);
    expect(resolveHarness(undefined, "worker")?.id).toBe(ORCA_ACP_HARNESS.id);
  });

  test("an explicit 'orca' still pins the in-process harness", () => {
    // A row that asked for the built-in keeps getting it — that is what makes the default's move
    // safe for anyone who opted in deliberately.
    expect(resolveHarness("orca", "worker")?.id).toBe(ORCA_HARNESS.id);
    expect(isInProcessHarness("orca", "worker")).toBe(true);
  });

  test("a deployment can pin the old default without a migration", () => {
    // The escape hatch for an environment we cannot reproduce. Without it, backing out a bad flip
    // would mean a code change and a redeploy.
    process.env.ORCHESTRA_DEFAULT_HARNESS = "orca";
    expect(defaultHarnessId("worker")).toBe("orca");
    expect(isInProcessHarness(null, "worker")).toBe(true);
  });

  test("an unknown harness resolves to null, and names itself in the error", () => {
    // The API stores what it is given, so this is where an unknown id is caught — and the message
    // has to name it, or the job fails with nothing to act on.
    expect(resolveHarness("opencode", "worker")).toBeNull();
    expect(unknownHarnessError("opencode")).toContain("opencode");
    expect(unknownHarnessError("opencode")).toContain("orca-acp");
  });

  test("every advertised harness is resolvable", () => {
    for (const spec of listHarnesses()) {
      expect(resolveHarness(spec.id, "worker")?.id).toBe(spec.id);
    }
  });
});
