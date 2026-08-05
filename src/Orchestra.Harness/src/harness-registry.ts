import type { HarnessConfig } from "./types.js";

/**
 * Which binary a harness id runs, and how.
 *
 * A code change with a test, not a database row someone can type. The API stores
 * whatever harness string it is given — exactly as it does for `Model` — and the worker
 * fails the job loudly here if the id has no entry, because the API cannot know what is
 * installed in an image it does not choose.
 */
export interface HarnessSpec {
  id: string;
  /** Human-readable, for the picker and for error messages. */
  name: string;
  description: string;
  /** Absent = the built-in in-process harness, no subprocess. */
  binary?: string;
  args?: string[];
  /** Extra environment for the subprocess. */
  env?: (cfg: HarnessConfig) => Record<string, string>;
}

/** The default: `@orchestra/agent` in this process. NULL and `orca` both mean this. */
export const ORCA_HARNESS: HarnessSpec = {
  id: "orca",
  name: "Orca (built-in)",
  description: "Orchestra's own agent, running in the worker process.",
};

/**
 * Orchestra's own agent, driven as a subprocess over ACP.
 *
 * Pure overhead against the in-process path on its face — and that is the point. It is
 * the only configuration where the client half of the protocol can be diffed against a
 * known-good reference, which is what `scripts/verify-acp-parity.sh` does. It is opt-in;
 * `orca` remains the default for every job and session.
 */
export const ORCA_ACP_HARNESS: HarnessSpec = {
  id: "orca-acp",
  name: "Orca over ACP",
  description: "Orchestra's own agent as a subprocess speaking the Agent Client Protocol.",
  binary: process.env.ORCHESTRA_AGENT_BIN || "orchestra-agent",
  args: ["acp"],
};

const REGISTRY = new Map<string, HarnessSpec>([
  [ORCA_HARNESS.id, ORCA_HARNESS],
  [ORCA_ACP_HARNESS.id, ORCA_ACP_HARNESS],
]);

export function listHarnesses(): HarnessSpec[] {
  return [...REGISTRY.values()];
}

/**
 * What a job with no harness of its own runs.
 *
 * **`orca-acp` in a worker sandbox, `orca` in-process everywhere else.**
 *
 * The flip is the point of this work: an ACP agent is the one shape that lets a consumer bring
 * their own, and a path we do not use ourselves is a path that rots. Running our own agent over
 * the protocol every time is what keeps the client half honest — the alternative is discovering
 * its gaps when someone else's agent hits them.
 *
 * In-process is **not** deprecated and is not going away. It stays for the local TUI, where a
 * subprocess is pure overhead on a developer's machine, and — more importantly — it remains the
 * *reference implementation* the parity gate diffs against. Delete it and the gate has nothing to
 * compare to; the two findings that gate produced would both have shipped.
 *
 * `ORCHESTRA_DEFAULT_HARNESS` exists so a deployment can pin the old behavior without a migration
 * if the flip goes wrong in an environment we cannot reproduce.
 */
export function defaultHarnessId(runtime: "worker" | "local-tui" | undefined): string {
  if (runtime === "local-tui") return ORCA_HARNESS.id;
  const override = process.env.ORCHESTRA_DEFAULT_HARNESS?.trim();
  return override || ORCA_ACP_HARNESS.id;
}

/**
 * Resolve a harness id to what runs it.
 *
 * NULL/empty deliberately resolves through `defaultHarnessId` rather than being frozen to `orca`:
 * a stored NULL means "whatever this platform's default is", which is what lets the default move
 * without a backfill of every historical row. A row that wants the built-in specifically stores
 * `orca` explicitly. An unknown id returns null so the worker can fail it by name.
 */
export function resolveHarness(
  id: string | undefined | null,
  runtime?: "worker" | "local-tui",
): HarnessSpec | null {
  const trimmed = (id ?? "").trim() || defaultHarnessId(runtime);
  return REGISTRY.get(trimmed) ?? null;
}

export function isInProcessHarness(
  id: string | undefined | null,
  runtime?: "worker" | "local-tui",
): boolean {
  const spec = resolveHarness(id, runtime);
  return spec !== null && !spec.binary;
}

/** The message a worker fails a job with when its harness id has no registry entry. */
export function unknownHarnessError(id: string): string {
  return (
    `Unknown harness "${id}". This worker image supports: ` +
    `${listHarnesses().map((h) => h.id).join(", ")}.`
  );
}
