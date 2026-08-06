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
  /**
   * Append a note to conversation history without starting a turn — no `turn_start`/
   * `turn_end`, no model call, no response solicited. It just sits at the tail,
   * waiting to be included as context on the next real prompt.
   *
   * Deliberately not folded into `setSystemPrompt`: the system prompt sits at the head
   * of every request, so changing it (e.g. on every mode switch) invalidates the cached
   * prefix of the entire conversation so far — for OpenAI's automatic prompt caching
   * that is the whole history, and it would do the same to Anthropic's cache_control
   * breakpoints if this codebase set any. Appending to the tail instead costs nothing
   * beyond what a normal new turn already costs: the prefix up through the last turn
   * stays byte-identical, so a cache built on it is still eligible for reuse.
   */
  injectNote(text: string): void;
  /**
   * Reset rolling-memory bookkeeping so the *next* `prompt()` composes as if it were
   * turn 1 of a new session — no summary, no session/turn anchors. Does NOT touch
   * `state.history`: nothing already said becomes unreadable, only what gets composed
   * into the model's next request shrinks. `runTurn()` does the rest — with
   * `sessionAnchorIndex` unset, it treats the next pushed message as the session's
   * first turn and `composeContext` slices history starting exactly there.
   */
  resetContext(): void;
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
    injectNote(text: string) {
      state.history.push({ role: "user", content: text });
    },
    resetContext() {
      state.memory = { summary: "" };
    },
  };
}
