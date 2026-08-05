import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ScriptedProvider, TEST_MODEL, type ScriptStep } from "@orchestra/agent";
import { AgentHarness } from "../agent-harness.js";
import { InProcessHarnessSink } from "../adapters/in-process-sink.js";
import { QueueFollowUpSource } from "../follow-up-queue.js";
import { inProcessTurnExecutor } from "../in-process-executor.js";
import { AcpTurnExecutor } from "./executor.js";
import { spawnAcpAgent } from "./subprocess.js";
import type { HarnessConfig, HarnessEvent } from "../types.js";

/**
 * The parity harness: run one scripted scenario through both executors and compare.
 *
 * This is the gate the ACP work is measured against. The in-process path is the
 * reference implementation, so feature parity is not a judgement call — it is whether
 * the two `HarnessEvent` streams are equal after normalizing, **by named field**, only
 * what is legitimately non-deterministic.
 */

/** Where the `orchestra-agent` CLI lives, run under bun rather than relying on PATH. */
export const AGENT_CLI = join(import.meta.dir, "..", "..", "..", "Orchestra.Agent", "src", "cli.ts");

export function parityHarnessConfig(cwd: string, overrides: Partial<HarnessConfig> = {}): HarnessConfig {
  return {
    mode: "interactive",
    cwd,
    scratchDir: join(cwd, ".orchestra"),
    scriptScratchDir: join(cwd, ".orchestra", "scripts"),
    initialPrompt: "do the thing",
    promptTimeoutMs: 30_000,
    idleTimeoutMs: 20,
    waitingHumanTimeoutMs: 20,
    autonomousIdleMs: 20,
    autoContinueMax: 0,
    maxSteps: 8,
    rateLimit: { maxRetries: 0, baseDelayMs: 0, maxDelayMs: 0 },
    runtime: "local-tui",
    ...overrides,
  };
}

/** Run the scenario through the in-process executor — the reference stream. */
export async function runInProcess(
  script: ScriptStep[],
  cfg: HarnessConfig,
  drive?: (harness: AgentHarness) => Promise<void>,
): Promise<HarnessEvent[]> {
  const provider = new ScriptedProvider(script);
  const sink = new InProcessHarnessSink();
  const harness = new AgentHarness(cfg, {
    followUp: new QueueFollowUpSource(),
    sink,
    modelProvider: provider,
    model: TEST_MODEL,
    createExecutor: inProcessTurnExecutor,
  });
  const run = harness.run();
  await drive?.(harness);
  await run;
  lastInProcessSystemPrompt = provider.lastSystemPrompt;
  return sink.events;
}

/**
 * The system prompt each side's model actually saw.
 *
 * Compared explicitly rather than left to the event streams, because **the event streams cannot
 * see it**: a fake model ignores the prompt, so both sides produce identical events whether the
 * prompt crossed the protocol or not. That is exactly how phase 1 shipped an `orca-acp` session
 * running with an empty system prompt — no worker directives, no AGENTS.md, no mode directive —
 * with a green parity gate.
 */
export let lastInProcessSystemPrompt: string | null = null;
export let lastAcpSystemPrompt: string | null = null;

/**
 * Run the *same* scenario through `AcpTurnExecutor` against `orchestra-agent acp`.
 *
 * The script is written to a temp file and the subprocess is started with
 * `--scripted-provider`, so both sides consume identical model output and the only
 * difference between the two runs is the protocol hop. Without that seam the gate would
 * need a live model, which makes it non-deterministic and unrunnable in CI.
 */
export async function runOverAcp(
  script: ScriptStep[],
  cfg: HarnessConfig,
  drive?: (harness: AgentHarness) => Promise<void>,
): Promise<HarnessEvent[]> {
  const scriptDir = mkdtempSync(join(tmpdir(), "orca-acp-script-"));
  const scriptPath = join(scriptDir, "script.json");
  writeFileSync(scriptPath, JSON.stringify(script), "utf8");
  // Where the subprocess writes the system prompt its model was handed. A subprocess is the whole
  // point, so the parent cannot read it any other way.
  const promptDumpPath = join(scriptDir, "system-prompt.txt");
  lastAcpSystemPrompt = null;

  const sink = new InProcessHarnessSink();
  const harness = new AgentHarness(cfg, {
    followUp: new QueueFollowUpSource(),
    sink,
    modelProvider: new ScriptedProvider(script),
    model: TEST_MODEL,
    createExecutor: (ctx) =>
      new AcpTurnExecutor({
        model: ctx.model,
        cwd: ctx.cwd,
        systemPrompt: ctx.systemPrompt,
        tools: ctx.tools,
        maxSteps: ctx.maxSteps ?? 80,
        agentMode: ctx.cfg.agentMode ?? "agent",
        log: ctx.log,
        logError: ctx.logError,
        connect: (receive, onExit) =>
          spawnAcpAgent({
            binary: process.execPath,
            args: [
              "run",
              AGENT_CLI,
              "acp",
              "--cwd",
              ctx.cwd,
              "--max-steps",
              String(ctx.maxSteps ?? 80),
              "--scripted-provider",
              scriptPath,
            ],
            cwd: ctx.cwd,
            env: { ORCHESTRA_SCRIPTED_PROMPT_DUMP: promptDumpPath },
            receive,
            onExit,
            log: (line) => ctx.log(`[acp] ${line}`),
          }),
      }),
  });

  const run = harness.run();
  await drive?.(harness);
  await run;
  lastAcpSystemPrompt = existsSync(promptDumpPath) ? readFileSync(promptDumpPath, "utf8") : null;
  return sink.events;
}

/**
 * Erase what is legitimately non-deterministic — and nothing else.
 *
 * Every field cleared here is named explicitly. The alternative, dropping whole event
 * types from the comparison, would let the gate pass while the feature is broken, which
 * is the exact failure ADR-19 is about.
 *
 * What is normalized, and why each one is genuinely not a behavioral difference:
 *   - `timestamp`  — wall clock.
 *   - `toolCallId` — the agent mints these; over ACP they round-trip as opaque strings.
 *     Their *correlation* is still asserted separately by `toolCallCorrelation()`.
 *   - `harness.stopped.reason` on the ACP side is unchanged; nothing is exempted here.
 */
export function normalizeEvents(events: HarnessEvent[]): unknown[] {
  return events.filter((e) => !IN_PROCESS_ONLY.has(e.type)).map((event) => normalizeEvent(event));
}

/**
 * The one *named* divergence, and the reason it is legitimate.
 *
 * These report how the in-process loop managed its own context window — when it compressed
 * history, what it folded into memory. They are telemetry about a context strategy that lives
 * inside `@orchestra/agent`, and ACP has no update for any of it.
 *
 * `context_compose` is on this list for a narrower reason and is NOT a lost fact: ACP models the
 * same thing as `usage_update`'s `used`/`size`, and it does round-trip — the transcript's context
 * indicator works over ACP. What differs is *cadence*: in-process emits one per step, ACP one per
 * assistant message. Comparing the streams element-for-element would therefore fail on a
 * difference that is not behavioral, so the equality check skips it and
 * `"usage crosses the protocol"` asserts it arrives.
 *
 * This list is exhaustive and is asserted from both directions by
 * `assertOnlyKnownDivergences()`: every type here must be absent from the ACP stream,
 * and no *other* type may be missing from it. A whole event type quietly disappearing
 * is what ADR-19 is about, so it is checked, not waved through.
 */
export const IN_PROCESS_ONLY: ReadonlySet<string> = new Set([
  "context_compose",
  "context_compress_start",
  "context_compress_end",
  "context_retry",
  "agent.memory_snapshot",
]);

/**
 * Prove the exemption above is the *only* thing the ACP stream is missing.
 *
 * Returns a description of any unexpected difference in the set of event types, so a
 * failure names the type that vanished rather than reporting two unequal arrays.
 */
export function assertOnlyKnownDivergences(
  reference: HarnessEvent[],
  acp: HarnessEvent[],
): string[] {
  const refTypes = new Set(reference.map((e) => e.type));
  const acpTypes = new Set(acp.map((e) => e.type));
  const problems: string[] = [];

  for (const type of refTypes) {
    if (!acpTypes.has(type) && !IN_PROCESS_ONLY.has(type)) {
      problems.push(`"${type}" is produced in-process but never over ACP — undeclared divergence`);
    }
  }
  for (const type of acpTypes) {
    if (!refTypes.has(type)) {
      problems.push(`"${type}" is produced over ACP but never in-process — new vocabulary`);
    }
    if (IN_PROCESS_ONLY.has(type)) {
      problems.push(`"${type}" is declared in-process-only but appeared over ACP`);
    }
  }
  return problems;
}

const TOOL_CALL_ID_FIELDS = new Set(["toolCallId"]);

function normalizeEvent(event: HarnessEvent): unknown {
  return normalizeValue(event as unknown);
}

function normalizeValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(normalizeValue);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      if (key === "timestamp") continue;
      if (TOOL_CALL_ID_FIELDS.has(key)) {
        out[key] = "<tool-call-id>";
        continue;
      }
      if (key === "id" && typeof val === "string" && val.startsWith("call_")) {
        out[key] = "<tool-call-id>";
        continue;
      }
      out[key] = normalizeValue(val);
    }
    return out;
  }
  return value;
}

/**
 * The correlation the id normalization above would otherwise hide: every
 * `tool_execution_end` must pair with a `tool_execution_start` that came before it, and
 * with the same id. Asserted separately so erasing the ids costs nothing.
 */
export function toolCallCorrelation(events: HarnessEvent[]): string[] {
  const open = new Map<string, string>();
  const pairs: string[] = [];
  for (const event of events) {
    if (event.type === "tool_execution_start") open.set(event.toolCallId, event.toolName);
    if (event.type === "tool_execution_end") {
      const name = open.get(event.toolCallId);
      pairs.push(name === undefined ? `UNMATCHED:${event.toolName}` : `${name}->${event.toolName}`);
      open.delete(event.toolCallId);
    }
  }
  for (const [, name] of open) pairs.push(`UNCLOSED:${name}`);
  return pairs;
}

/** A compact `type` list, for a failure message that says *where* the streams diverged. */
export function eventTypes(events: HarnessEvent[]): string[] {
  return events.filter((e) => !IN_PROCESS_ONLY.has(e.type)).map((e) => e.type);
}
