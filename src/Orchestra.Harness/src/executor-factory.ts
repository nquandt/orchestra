import { AcpTurnExecutor } from "./acp/executor.js";
import { spawnAcpAgent } from "./acp/subprocess.js";
import { inProcessTurnExecutor } from "./in-process-executor.js";
import { isInProcessHarness, resolveHarness, unknownHarnessError } from "./harness-registry.js";
import type {
  AgentMode,
  PlanEntry,
  TurnExecutor,
  TurnExecutorContext,
  TurnExecutorFactory,
} from "./types.js";

export interface ExecutorFactoryHooks {
  /** Forwarded to `harness.plan`. */
  onPlan?: (entries: PlanEntry[]) => void;
  /** An ACP agent reporting its own mode changed — forwarded to `harness.mode_changed`. */
  onModeChanged?: (mode: AgentMode) => void;
}

/**
 * Pick the executor a config asks for.
 *
 * This replaces the direct `createSession(...)` construction in `AgentHarness`, and it
 * is the *only* place that knows more than one kind of agent exists. Everything above
 * it — auto-continue, deliverables, NEEDS_HUMAN, step limits, the whole harness loop —
 * is shared by every harness, which is the seam correction this work is built on.
 */
export function createTurnExecutor(hooks: ExecutorFactoryHooks = {}): TurnExecutorFactory {
  return async (ctx: TurnExecutorContext): Promise<TurnExecutor> => {
    // The runtime decides what a NULL harness means: a worker sandbox gets ACP, the local TUI
    // gets in-process. Passing it here rather than baking one default into the registry is what
    // lets the same NULL row mean the right thing in both places.
    const runtime = ctx.cfg.runtime === "local-tui" ? "local-tui" : "worker";
    const spec = resolveHarness(ctx.cfg.harness, runtime);
    if (!spec) throw new Error(unknownHarnessError(ctx.cfg.harness ?? ""));
    if (isInProcessHarness(ctx.cfg.harness, runtime)) return inProcessTurnExecutor(ctx);

    ctx.log(`harness "${spec.id}": spawning ${spec.binary} ${(spec.args ?? []).join(" ")}`);

    return new AcpTurnExecutor({
      model: ctx.model,
      cwd: ctx.cwd,
      systemPrompt: ctx.systemPrompt,
      tools: ctx.tools,
      maxSteps: ctx.maxSteps ?? 80,
      agentMode: ctx.cfg.agentMode ?? "agent",
      // Both travel in the session's `_meta`. Dropping them is not a degraded session, it is a
      // different one: without the prompt the agent loses every Orchestra directive, AGENTS.md and
      // the mode directive; without the history a resumed session comes back with no memory of
      // itself. Phase 1 dropped both, and the parity gate could not see it because
      // `ScriptedProvider` ignores the system prompt.
      initialHistory: ctx.initialHistory,
      initialMemory: ctx.initialMemory,
      onPlan: hooks.onPlan,
      onModeChanged: hooks.onModeChanged,
      log: ctx.log,
      logError: ctx.logError,
      connect: (receive, onExit) =>
        spawnAcpAgent({
          binary: spec.binary!,
          args: [
            ...(spec.args ?? []),
            // The agent resolves paths against its own cwd, so the checkout must be
            // named explicitly rather than inherited — a subprocess started from the
            // worker's directory would otherwise silently operate on the wrong tree.
            "--cwd",
            ctx.cwd,
            ...(ctx.model.id ? ["--model", ctx.model.id] : []),
            ...(ctx.maxSteps ? ["--max-steps", String(ctx.maxSteps)] : []),
          ],
          cwd: ctx.cwd,
          env: spec.env?.(ctx.cfg) ?? {},
          receive,
          onExit,
          log: (line) => ctx.log(`[${spec.id}] ${line}`),
        }),
    });
  };
}
