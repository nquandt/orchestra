import { z } from "zod";
import { buildContinuePrompt, buildValidateResolvePrompt } from "@orchestra/agent-client";
import { createLocalSession, type RunnableSession, type RemoteSession, type TranscriptState } from "@orchestra/agent-client";
import type { HarnessEvent } from "@orchestra/agent-client";
import { runPipeline } from "@orchestra/pipeline";
import { SlashCommandRegistry } from "../lib/command-pattern.ts";
import { copyToClipboard } from "./clipboard.js";
import { commitFromTui, runCommitPreflightValidation, yieldForTui } from "./commit.js";
import { getConfig } from "../lib/config.ts";
import { latestAssistantText, rawTranscript, simplifiedTranscript } from "./transcript-export.js";
import { ValidateTuiLogger } from "./validate-tui.js";
import { printDetachHint, remoteCommandAllowed, REMOTE_CONNECTING_HINT } from "./remote-ui.js";
import type { RemoteConnectionPhase } from "@orchestra/agent-client";
import { isAgentMode } from "@orchestra/harness";

export const TUI_HELP_TEXT =
  "/mode <agent|plan|ask> switch agent mode · /model <id> switch model · /models list deployments · /continue resume task · /new start fresh session · /copy last assistant reply · /copys simplified chat · /copya full transcript · /commit AI message (no preflight validate) · /commit q quick · /commit validate preflight · /commitf force · /validate run workspace validation (auto-fix on failure) · /pr open pull request (remote sessions) · /end end remote session · /help commands · /exit quit (remote: detach, session keeps running)";

/** TUI session: local harness or remote sandbox relay. */
export type TuiSession = RunnableSession | RemoteSession;

export function isLocalSession(session: TuiSession): session is RunnableSession {
  return session.mode !== "remote";
}

export function isRemoteSession(session: TuiSession): session is RemoteSession {
  return session.mode === "remote";
}

/** Alias names that inject argv flags before dispatch. */
const TUI_ALIAS_ARGV: Record<string, { name: string; argv: string[] }> = {
  copys: { name: "copy", argv: ["--variant", "simplified"] },
  copya: { name: "copy", argv: ["--variant", "full"] },
  commitq: { name: "commit", argv: ["--quick"] },
  commitf: { name: "commit", argv: ["--force"] },
  commita: { name: "commit", argv: ["--force"] },
};

export function resolveTuiAlias(name: string, argv: string[]): { name: string; argv: string[] } {
  const alias = TUI_ALIAS_ARGV[name];
  if (alias) return { name: alias.name, argv: [...alias.argv, ...argv] };
  if (name.startsWith("commit") && name !== "commit") {
    const tail = name.slice("commit".length);
    const injected: string[] = [];
    if (tail.includes("f") || tail.startsWith("a")) injected.push("--force");
    if (tail.includes("q")) injected.push("--quick");
    return { name: "commit", argv: [...injected, ...argv] };
  }
  return { name, argv };
}

export interface TuiCommandDeps {
  sessionRef: { current: TuiSession | null };
  sessionIdRef: { current: string | null };
  /** Allows the TUI input loop to cancel in-flight long-running ops (phase 1). */
  cancelHandle?: { cancel: () => void };
  runtime: { exit: () => void };
  prompt?: string;
  cwd?: string;
  model?: string;
  autonomous?: boolean;
  scratchDir?: string;
  setInput: (value: string) => void;
  setError: (value: string | null) => void;
  setNotice: (value: string | null) => void;
  setSessionDir: (value: string | null) => void;
  setTranscript: (value: TranscriptState | ((prev: TranscriptState) => TranscriptState)) => void;
  setActiveModel?: (value: string | undefined) => void;
  newSession: () => Promise<void>;
  refreshTranscript: () => void;
  /** Set when running `orca agent --remote`; drives connect-time command gating. */
  remotePhase?: RemoteConnectionPhase | null;
  /** True only for keystrokes from the interactive TUI input loop (not agent/tool dispatch). */
  interactiveHuman?: boolean;
}

const modelArgsSchema = z.object({
  modelId: z.string().optional(),
});

const modeArgsSchema = z.object({
  mode: z.string().optional(),
});

const copyArgsSchema = z.object({
  variant: z.enum(["latest", "simplified", "full"]).optional().default("latest"),
});

const prArgsSchema = z.object({
  title: z.string().optional(),
});

const commitArgsSchema = z.object({
  force: z.boolean().optional().default(false),
  quick: z.boolean().optional().default(false),
  noValidate: z.boolean().optional().default(false),
  variant: z.string().optional(),
});

function requireSession(deps: TuiCommandDeps): TuiSession {
  const session = deps.sessionRef.current;
  if (!session) throw new Error("No active session");
  return session;
}

function requireLocalSession(deps: TuiCommandDeps, command: string): RunnableSession {
  const session = requireSession(deps);
  if (!isLocalSession(session)) {
    throw new Error(`/${command} is not available in remote sessions`);
  }
  return session;
}

function requireRemoteSession(deps: TuiCommandDeps, command: string): RemoteSession {
  const session = requireSession(deps);
  if (!isRemoteSession(session)) {
    throw new Error(`/${command} is only available in remote sessions (orca agent tui --remote)`);
  }
  return session;
}

export type TuiCancelHandle = {
  /** Cancels in-flight long-running TUI ops like /commit preflight and /validate */
  cancel: () => void;
};

export type CancelableTuiOpContext = {
  /** Set by the TUI input loop when a cancelable op starts */
  cancelHandle?: { cancel: () => void };
};

export function createTuiCommandRegistry(): SlashCommandRegistry<TuiCommandDeps> {
  const registry = new SlashCommandRegistry<TuiCommandDeps>();

  registry.register({
    name: "continue",
    description: "Resume the active task with an explicit continuation prompt",
    handler: async (deps) => {
      deps.setInput("");
      const session = requireSession(deps);
      const state = session.getTranscript();
      const lastAssistant = latestAssistantText(state.messages);
      const continuation = buildContinuePrompt({
        lastAssistantText: lastAssistant ?? "",
        sessionGoal: deps.prompt?.trim() ?? "",
      });
      await session.submitFollowUp(continuation);
      deps.refreshTranscript();
      deps.setNotice("Sent /continue prompt to agent");
      deps.setError(null);
    },
  });

  registry.register({
    name: "new",
    description: "Start a fresh agent session",
    handler: async (deps) => {
      deps.setInput("");
      await deps.newSession();
    },
  });


  registry.register({
    name: "exit",
    description: "Quit the TUI (remote sessions detach and keep running — /end to end them)",
    handler: async (deps) => {
      deps.setInput("");
      const session = deps.sessionRef.current;
      let detachedId: string | null = null;
      if (session) {
        // Detach-by-default (spec/openspecs/session-attach.md): quitting the TUI
        // leaves a remote session running on its sandbox; only /end cancels it.
        if (isLocalSession(session)) {
          await session.abort().catch(() => undefined);
        } else {
          detachedId = session.jobId;
        }
        session.dispose();
        deps.sessionRef.current = null;
      }
      deps.runtime.exit();
      if (detachedId) printDetachHint(detachedId);
    },
  });

  registry.register({
    name: "end",
    description: "End the remote session (worker pushes final state, sandbox is deleted) and quit",
    handler: async (deps) => {
      deps.setInput("");
      const session = requireRemoteSession(deps, "end");
      deps.setNotice("Ending remote session…");
      await session.abort().catch(() => undefined);
      session.dispose();
      deps.sessionRef.current = null;
      deps.runtime.exit();
    },
  });

  registry.register({
    name: "help",
    description: "Show slash commands",
    handler: (deps) => {
      deps.setNotice(TUI_HELP_TEXT);
      deps.setInput("");
    },
  });

  registry.register({
    name: "copy",
    description: "Copy transcript text to clipboard",
    aliases: ["copys", "copya"],
    argsSchema: copyArgsSchema,
    handler: async (deps, args) => {
      deps.setInput("");
      const session = requireSession(deps);
      const state = session.getTranscript();
      let payload: string | null;
      let label: string;

      switch (args.variant) {
        case "simplified":
          payload = simplifiedTranscript(state);
          label = "simplified transcript";
          break;
        case "full":
          payload = rawTranscript(state);
          label = "full transcript";
          break;
        default:
          payload = latestAssistantText(state.messages);
          label = "latest assistant reply";
      }

      if (!payload?.trim()) {
        deps.setNotice(`Nothing to copy for ${label}`);
        deps.setError(null);
        return;
      }
      await copyToClipboard(payload);
      deps.setNotice(`Copied ${label} (${payload.length} chars) to clipboard`);
      deps.setError(null);
    },
  });

  registry.register({
    name: "models",
    description: "List available model deployments and agent definitions",
    handler: async (deps) => {
      const session = requireLocalSession(deps, "models");
      const models = await session.listModels();
      const agents = session.listAgentDefinitions();
      const parts: string[] = [];
      parts.push(models.length ? `Models: ${models.join(", ")}` : "No models found");
      if (agents.length) {
        parts.push(`Agents: ${agents.map((a) => `${a.id} (${a.model})`).join(", ")}`);
      }
      deps.setNotice(parts.join("  ·  "));
      deps.setError(null);
      deps.setInput("");
    },
  });

  registry.register({
    name: "model",
    description: "Switch model deployment or agent definition",
    argsSchema: modelArgsSchema,
    positionalField: "modelId",
    handler: async (deps, args) => {
      const modelId = args.modelId?.trim() ?? "";
      if (!modelId) {
        deps.setNotice("Usage: /model <deployment-id | agent-id>  (try /models to list both)");
        deps.setInput("");
        return;
      }
      const session = requireLocalSession(deps, "model");
      const label = await session.setModel(modelId);
      deps.refreshTranscript();
      deps.setNotice(`Switched to ${label}`);
      deps.setError(null);
      deps.setInput("");
      // Update the active model state so future sessions use this model or agent
      deps.setActiveModel?.(modelId);
    },
  });

  registry.register({
    name: "mode",
    description: "Switch agent mode: agent (full tools) · plan (read-only + plan) · ask (read-only)",
    argsSchema: modeArgsSchema,
    positionalField: "mode",
    handler: async (deps, args) => {
      const requested = args.mode?.trim().toLowerCase() ?? "";
      const session = requireSession(deps);
      if (!requested) {
        const current = isLocalSession(session) ? session.agentMode : "agent";
        deps.setNotice(`Mode: ${current}. Usage: /mode <agent|plan|ask>`);
        deps.setInput("");
        return;
      }
      if (!isAgentMode(requested)) {
        throw new Error(`Unknown mode "${requested}". Valid modes: agent, plan, ask`);
      }
      // Works in both session kinds, by different means: locally the harness swaps its
      // own tool set, remotely the sandbox is asked to. Neither is a prompt instruction.
      await session.setMode(requested);
      deps.refreshTranscript();
      deps.setNotice(
        requested === "agent"
          ? "Agent mode — full tool access"
          : `${requested === "plan" ? "Plan" : "Ask"} mode — the agent can read but not modify the workspace`,
      );
      deps.setError(null);
      deps.setInput("");
    },
  });

  registry.register({
    name: "validate",
    description: "Run workspace validation (.orchestra/pipeline.yaml)",
    handler: async (deps) => {
      deps.setInput("");
      // /validate runs the pipeline against the local workspace — meaningless
      // when the agent is executing remotely. (No session at all is fine: the
      // pipeline still runs, there's just no agent to auto-resolve failures.)
      const active = deps.sessionRef.current;
      if (active && !isLocalSession(active)) {
        throw new Error("/validate is not available in remote sessions");
      }
      deps.setError(null);
      deps.setNotice("Running validation… (Esc to cancel)");
      const logger = new ValidateTuiLogger(deps.setTranscript);
      logger.begin();

      // Allow the input loop (Esc) to cancel in-flight /validate.
      const abort = new AbortController();
      deps.cancelHandle = { cancel: () => abort.abort() };

      let result: any;
      try {
        result = await runPipeline({
          workflow: "validate",
          repoDir: deps.cwd ?? process.cwd(),
          context: "sandbox",
          onEvent: (event) => logger.handleEvent(event),
          signal: abort.signal as any,
        } as any);

        if (result.success) {
          deps.setNotice(result.message ?? `Validation passed (${result.workflow}, ${result.context})`);
          deps.setError(null);
          return;
        }

        const report = logger.buildReport(result);
        deps.setError(result.message ?? `Validation failed (exit ${result.exitCode})`);

        const session = deps.sessionRef.current;
        if (!session) {
          deps.setNotice("Validation failed — no active session to auto-resolve");
          return;
        }

        const resolvePrompt = buildValidateResolvePrompt({
          report,
          sessionGoal: deps.prompt?.trim() ?? "",
        });
        await session.submitFollowUp(resolvePrompt);
        deps.refreshTranscript();
        deps.setNotice("Validation failed — sent resolve prompt to agent");
      } catch (err) {
        if ((err as any)?.name === "AbortError") {
          deps.setNotice("Cancelled /validate");
          deps.setError(null);
          return;
        }
        throw err;
      } finally {
        deps.cancelHandle = undefined;
      }
    },
  });

  registry.register({
    name: "commit",
    description: "Stage and commit with an AI-generated message from the diff",
    aliases: ["commitf", "commita", "commitq"],
    argsSchema: commitArgsSchema,
    positionalField: "variant",
    handler: async (deps, args, raw) => {
      deps.setInput("");
      deps.setError(null);
      deps.setNotice(null);
      const session = requireLocalSession(deps, "commit");
      const state = session.getTranscript();
      const variant = args.variant?.trim().toLowerCase();
      const quick = args.quick || variant === "q" || variant === "quick";
      // In interactive TUI, skip validation by default (harness runs it at agent_end)
      // User can force validation with /commit validate
      const shouldValidate = variant === "validate" || variant === "v";
      const noValidate = args.noValidate || (deps.interactiveHuman === true && !shouldValidate);
      const repoDir = deps.cwd ?? process.cwd();
      const logger = new ValidateTuiLogger(deps.setTranscript);

      // Allow the input loop (Esc) to cancel in-flight /commit.
      const abort = new AbortController();
      deps.cancelHandle = { cancel: () => abort.abort() };

      try {
        if (noValidate) {
          logger.log("commit · skipping preflight (validates at agent_end or operator override)");
          deps.setNotice("Skipping preflight…");
          await yieldForTui();
        } else {
          deps.setNotice("Running validation before commit… (Esc to cancel)");
          logger.log("commit · preflight validation…");
          await yieldForTui();
          const preflight = await runCommitPreflightValidation({
            cwd: repoDir,
            onEvent: (event) => logger.handleEvent(event),
          });

          if (preflight.skipped) {
            logger.log(preflight.message);
          } else if (preflight.success) {
            deps.setNotice(preflight.message ?? "Validation passed");
          }
          if (!preflight.success) {
            deps.setError(preflight.message);
            deps.setInput("");
            return;
          }
          if (abort.signal.aborted) throw new DOMException("Aborted", "AbortError");
        }

        if (!quick) {
          deps.setNotice("Generating commit message… (Esc to cancel)");
          logger.log("commit · generating message…");
          await yieldForTui();
        } else {
          logger.log("commit · quick message…");
          deps.setNotice("Generating commit message… (Esc to cancel)");
          await yieldForTui();
        }

        if (abort.signal.aborted) throw new DOMException("Aborted", "AbortError");

        const cfg = getConfig({});
        const prefix = cfg.taskId ? `[orchestra:${cfg.taskId}]` : "[orchestra]";
        const { sha, message } = await commitFromTui({
          quick,
          transcript: state,
          prefix,
          sessionGoal: deps.prompt?.trim() || undefined,
          cwd: deps.cwd,
          model: deps.model,
          force: args.force,
        });
        logger.log(`commit · ${sha.slice(0, 12)}`);
        logger.log(message);
        deps.setNotice(`Committed · ${sha.slice(0, 12)}`);
        deps.setError(null);
      } catch (err) {
        if ((err as any)?.name === "AbortError") {
          deps.setNotice("Cancelled /commit");
          deps.setError(null);
          return;
        }
        deps.setError((err as Error).message);
      } finally {
        deps.cancelHandle = undefined;
      }
    },
  });

  registry.register({
    name: "pr",
    description: "Open a pull request for the remote session branch",
    argsSchema: prArgsSchema,
    positionalField: "title",
    handler: async (deps, args) => {
      deps.setInput("");
      const session = requireRemoteSession(deps, "pr");
      deps.setError(null);
      deps.setNotice("Creating pull request…");
      const result = await session.createPullRequest(args.title?.trim() || undefined);
      deps.setNotice(result.url ? `Pull request created: ${result.url}` : "PR request accepted (no URL returned yet — check the job)");
    },
  });

  return registry;
}

const defaultRegistry = createTuiCommandRegistry();

export async function dispatchTuiCommand(
  text: string,
  deps: TuiCommandDeps,
  registry: SlashCommandRegistry<TuiCommandDeps> = defaultRegistry,
): Promise<"not_a_command" | "handled"> {
  const trimmed = text.trim();
  if (trimmed.startsWith("/")) {
    const rawName = trimmed.slice(1).split(/\s+/)[0] ?? "";
    const { name } = resolveTuiAlias(rawName, []);
    if (!remoteCommandAllowed(deps.remotePhase, name)) {
      deps.setError(REMOTE_CONNECTING_HINT);
      deps.setInput("");
      return "handled";
    }
  }

  const result = await registry.dispatch(text, deps, { resolveAlias: resolveTuiAlias });
  if (result === "not_a_command") return "not_a_command";
  if (result === "handled") return "handled";
  deps.setError(result.message);
  deps.setInput("");
  return "handled";
}
