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

/** NULL / empty / `orca` all resolve to the built-in. An unknown id returns null. */
export function resolveHarness(id: string | undefined | null): HarnessSpec | null {
  const trimmed = (id ?? "").trim();
  if (!trimmed) return ORCA_HARNESS;
  return REGISTRY.get(trimmed) ?? null;
}

export function isInProcessHarness(id: string | undefined | null): boolean {
  const spec = resolveHarness(id);
  return spec !== null && !spec.binary;
}

/** The message a worker fails a job with when its harness id has no registry entry. */
export function unknownHarnessError(id: string): string {
  return (
    `Unknown harness "${id}". This worker image supports: ` +
    `${listHarnesses().map((h) => h.id).join(", ")}.`
  );
}
