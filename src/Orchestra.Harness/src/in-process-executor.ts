import { createSession } from "@orchestra/agent";
import type { TurnExecutor, TurnExecutorContext } from "./types.js";

/**
 * The default executor: `@orchestra/agent` running in this process, exactly as
 * `AgentHarness` constructed it before the seam existed.
 *
 * `AgentSession` already satisfies `TurnExecutor`, so this is a construction site
 * rather than an adapter — which is the evidence that the seam is at the right
 * altitude. Anything that has to be wrapped here would belong in the harness.
 */
export function inProcessTurnExecutor(ctx: TurnExecutorContext): TurnExecutor {
  return createSession({
    cwd: ctx.cwd,
    model: ctx.model,
    client: ctx.client,
    tools: ctx.tools,
    systemPrompt: ctx.systemPrompt,
    initialHistory: ctx.initialHistory,
    initialMemory: ctx.initialMemory,
    maxSteps: ctx.maxSteps,
  });
}
