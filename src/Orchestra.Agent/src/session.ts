import { FoundryClient } from "./provider/foundry.js";
import type { ModelProvider } from "./provider/model-provider.js";
import { loadFoundryConfig } from "./config/foundry-config.js";
import { buildTools } from "./tools/index.js";
import { runTurn, type LoopState } from "./loop.js";
import type { Message, ModelInfo, ToolDefinition } from "./types.js";
import type { AgentEvent, AgentEventHandler } from "./events.js";
import type { SessionMemory } from "./context/types.js";

export interface AgentSession {
  prompt(text: string): Promise<void>;
  /** Alias for prompt() — a session is always idle between turns, so steering starts a fresh turn. */
  steer(text: string): Promise<void>;
  abort(): Promise<void>;
  subscribe(handler: AgentEventHandler): () => void;
  setModel(model: ModelInfo): void;
  setSystemPrompt(systemPrompt: string): void;
  /**
   * Replace the tool set offered to the model. `loop.ts` reads `state.tools` fresh
   * on every step, so a swap takes effect from the next step without restarting
   * the session — the same property that lets setSystemPrompt be a plain mutator.
   */
  setTools(tools: ToolDefinition[]): void;
  readonly model: ModelInfo;
}

export interface CreateSessionOptions {
  cwd: string;
  model: ModelInfo;
  client?: ModelProvider;
  systemPrompt?: string;
  tools?: ToolDefinition[];
  maxSteps?: number;
  /** Restored conversation history when resuming a persisted session. */
  initialHistory?: Message[];
  /** Restored rolling memory when resuming a persisted session. */
  initialMemory?: SessionMemory;
}

export async function resolveModel(
  requestedModelId?: string,
  existingClient?: ModelProvider,
): Promise<{ client: ModelProvider; model: ModelInfo }> {
  const client = existingClient ?? new FoundryClient(loadFoundryConfig());
  const models = await client.listModels();
  if (models.length === 0) throw new Error("No chat-capable Foundry deployments found");
  const preferred = models.find((m) => m.id === "gpt-5.4-nano");
  const model =
    (requestedModelId ? models.find((m) => m.id === requestedModelId) : undefined) ??
    preferred ??
    models[0];
  return { client, model };
}

export function createSession(opts: CreateSessionOptions): AgentSession {
  const client = opts.client ?? new FoundryClient(loadFoundryConfig());
  const state: LoopState = {
    cwd: opts.cwd,
    client,
    model: opts.model,
    systemPrompt: opts.systemPrompt ?? "",
    tools: opts.tools ?? buildTools(),
    history: opts.initialHistory ? [...opts.initialHistory] : ([] as Message[]),
    memory: opts.initialMemory ? { ...opts.initialMemory } : { summary: "" },
    maxSteps: opts.maxSteps ?? 80,
    handlers: new Set(),
    abortController: null,
  };

  return {
    get model() {
      return state.model;
    },
    async prompt(text: string) {
      await runTurn(state, text);
    },
    async steer(text: string) {
      await runTurn(state, text);
    },
    async abort() {
      state.abortController?.abort();
    },
    subscribe(handler: AgentEventHandler) {
      state.handlers.add(handler);
      return () => state.handlers.delete(handler);
    },
    setModel(model: ModelInfo) {
      state.model = model;
    },
    setSystemPrompt(systemPrompt: string) {
      state.systemPrompt = systemPrompt;
    },
    setTools(tools: ToolDefinition[]) {
      state.tools = tools;
    },
  };
}
