// The composer: a prompt goes to the queue, or (when a turn runs and the harness can) steers the running turn.
import { useLayoutEffect, useRef, useState } from "react";
import { ArrowUp, ChevronDown, ImagePlus, ListPlus, Navigation, X } from "lucide-react";
import type { ApprovalMode, ModelChoice, QueuedPrompt, SessionSummary, Usage } from "@orchestra/client-core/types.ts";
import { cn, fmtTokens } from "../lib/utils.ts";
import { Button } from "./ui/button.tsx";
import { ModelSelect } from "./model-select.tsx";
import { ApprovalModeSelect } from "./approval-mode-select.tsx";
import { visibleQueue, type PromptText } from "../lib/prompt-text.ts";

export function Composer({ session, queue: allQueued, promptText, usage, models, above, fixedHeight = false, placeholder: inputPlaceholder, onStop, onSend, onCancelQueued, onModel, onApprovalMode }: {
  session: SessionSummary; queue: QueuedPrompt[]; usage: Usage;
  /** The text of each queued prompt; a prompt with none to show is left out (lib/prompt-text.ts). */
  promptText?: PromptText;
  /** The models that the account can use. Empty: the select shows the models that the harness reported. */
  models: ModelChoice[];
  /** A panel above the queue (the failure panel). */
  above?: React.ReactNode;
  /** The prompt box keeps two lines of height and scrolls; it does not grow with the text. */
  fixedHeight?: boolean;
  /** Placeholder and Stop action used by a lead thread. */
  placeholder?: string;
  onStop?: () => void;
  onSend: (text: string, intent: "queue" | "steer") => void;
  onCancelQueued: (id: string) => void;
  /** Select a model: the answer is "pending", and the config of the session tells the result. */
  onModel: (model: string) => Promise<void>;
  /** Select the session's tool-approval policy. */
  onApprovalMode: (mode: ApprovalMode) => Promise<void>;
}) {
  const queue = visibleQueue(allQueued, promptText);
  const caps = new Set(session.capabilities);
  const running = session.status === "running" || session.status === "starting";
  const canSteer = running && caps.has("prompt.steer");
  const [intent, setIntent] = useState<"queue" | "steer">("steer");
  const [text, setText] = useState("");
  const [modelError, setModelError] = useState<string | null>(null);
  const [approvalError, setApprovalError] = useState<string | null>(null);
  const config = session.config;
  // What the person selected, else what the harness reported. Never "applied" before the harness says so.
  const model = config.desiredModel ?? config.model;
  const pending = config.configStatus === "pending";
  const rejected = config.configStatus === "rejected" ? config.configError ?? "the agent refused the model" : null;
  const approvalMode = config.approvalMode ?? "auto";
  const approvalPending = config.approvalStatus === "pending";
  const approvalRejected = config.approvalStatus === "rejected" ? config.approvalError ?? "the agent refused the approval mode" : null;
  const chooseApprovalMode = (next: ApprovalMode) => {
    if (next === approvalMode) return;
    setApprovalError(null);
    onApprovalMode(next).catch((error: unknown) => setApprovalError(error instanceof Error ? error.message : String(error)));
  };
  const choices: ModelChoice[] = models.length > 0 ? models
    : config.models.map((m) => ({ id: m.id, provider: "harness", label: m.label }));
  const choose = (next: string) => {
    if (!next || next === model) return;
    setModelError(null);
    onModel(next).catch((e: unknown) => setModelError(e instanceof Error ? e.message : String(e)));
  };
  const [thinking, setThinking] = useState(session.config.thinking);
  const ref = useRef<HTMLTextAreaElement>(null);
  const effective = canSteer ? intent : "queue";

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || fixedHeight) return;
    el.style.height = "auto";
    el.style.height = Math.min(el.scrollHeight, 200) + "px";
  }, [text, fixedHeight]);

  const send = () => {
    const t = text.trim();
    if (!t) return;
    onSend(t, effective);
    setText("");
  };
  const ctx = caps.has("usage.context") && usage.contextSize ? Math.round(((usage.contextUsed ?? 0) / usage.contextSize) * 100) : undefined;
  const promptPlaceholder = inputPlaceholder ?? (session.status === "paused" ? "A prompt starts a new sandbox" : running ? (effective === "steer" ? "Steer the running turn" : "Add to the queue") : "Prompt");

  return (
    <div className="shrink-0 border-t border-border bg-background">
      <div className="mx-auto box-content max-w-reading px-4 pt-2 sm:px-6">
        {above}
        {queue.length > 0 && (
          <div className="mb-1.5 space-y-1" aria-label="Queue">
            {queue.map((p) => (
              <div key={p.id} className="flex items-center gap-2 rounded-md border border-dashed border-border px-2 py-1 text-xs">
                <ListPlus className="size-3.5 shrink-0 text-muted-foreground" />
                <span className="text-muted-foreground">Queued</span>
                <span className="min-w-0 flex-1 truncate">{p.text}</span>
                <button aria-label="Cancel queued prompt" onClick={() => onCancelQueued(p.id)} className="flex size-10 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"><X className="size-3.5" /></button>
              </div>
            ))}
          </div>
        )}
        <form className="field-focus rounded-lg border border-input bg-field" onSubmit={(e) => { e.preventDefault(); send(); }}>
          <textarea ref={ref} value={text} rows={fixedHeight ? 2 : 1} onChange={(e) => setText(e.target.value)} placeholder={promptPlaceholder} aria-label={inputPlaceholder ? "Reply to the lead" : "Prompt"}
            onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !("ontouchstart" in window)) { e.preventDefault(); send(); } }}
            className={cn("block w-full resize-none bg-transparent", fixedHeight ? "h-10 overflow-y-auto" : "max-h-[200px]", "px-3 pt-2.5 pb-1 text-[13px] leading-5 placeholder:text-faint")} />
          <div className="flex flex-wrap items-center gap-1 px-1.5 pb-1.5">
            {!onStop && caps.has("prompt.image") && <Button variant="ghost" size="iconSm" className="min-h-7 min-w-7" aria-label="Add an image" title="Add an image (mock)"><ImagePlus /></Button>}
            {caps.has("session.configure") && choices.length > 0 && (
              <div className="relative max-w-[10rem]">
                <ModelSelect label="Model" value={model} models={choices} onChange={choose}
                  className="h-7 min-h-7 max-w-[10rem] appearance-none rounded-md border-0 bg-transparent px-1.5 pr-5 text-[13px] text-muted-foreground hover:bg-field-hover" />
                <ChevronDown aria-hidden="true" className="pointer-events-none absolute right-1 top-2 size-3 text-faint" />
              </div>
            )}
            {!onStop && <ApprovalModeSelect value={approvalMode} onChange={chooseApprovalMode}
              className="h-7 min-h-7 w-[4.75rem] border-0 px-1 text-xs" />}
            {pending && <span role="status" className="text-[11px] text-muted-foreground">Waiting for the agent…</span>}
            {approvalPending && !onStop && <span role="status" className="text-[11px] text-muted-foreground">Updating approval…</span>}
            {caps.has("config.thinking") && session.config.thinkingLevels && (
              <label className="relative inline-flex items-center">
                <select aria-label="Thinking" value={thinking} onChange={(e) => setThinking(e.target.value)}
                  className="h-7 min-h-7 appearance-none rounded-md border-0 bg-transparent py-0 pl-1 pr-5 text-[13px] text-muted-foreground hover:bg-field-hover">
                  {session.config.thinkingLevels.map((t) => <option key={t} value={t}>Thinking: {t}</option>)}
                </select>
                <ChevronDown aria-hidden="true" className="pointer-events-none absolute right-1 size-3 text-faint" />
              </label>
            )}
            {ctx !== undefined && !onStop && <span className="hidden px-1 text-[11px] text-muted-foreground tabular-nums sm:inline" title={`${fmtTokens(usage.contextUsed ?? 0)} of ${fmtTokens(usage.contextSize ?? 0)} tokens`}>ctx {ctx}%</span>}
            <div className="ml-auto flex items-center gap-1">
              {canSteer && !onStop && (
                <div role="radiogroup" aria-label="Delivery" className="flex rounded-md border border-border bg-field p-0.5 text-[11px]">
                  {(["steer", "queue"] as const).map((k) => (
                    <button key={k} type="button" role="radio" aria-checked={intent === k} onClick={() => setIntent(k)}
                      className={cn("flex min-h-7 items-center gap-1 rounded px-1.5 py-0.5", intent === k ? "bg-segment-on font-medium text-foreground shadow-[0_0_0_1px_var(--color-input),0_1px_1px_rgba(16,18,24,0.04)] dark:shadow-none" : "text-muted-foreground")}>
                      {k === "steer" ? <Navigation className="size-3" /> : <ListPlus className="size-3" />}{k === "steer" ? "Steer" : "Queue"}
                    </button>
                  ))}
                </div>
              )}
              {onStop && <Button variant="ghost" size="sm" className="h-7 px-2 text-muted-foreground" onClick={onStop}>Stop</Button>}
              {onStop && caps.has("prompt.image") && <Button variant="ghost" size="iconSm" className="min-h-7 min-w-7" aria-label="Add an image" title="Add an image (mock)"><ImagePlus /></Button>}
              <Button type="submit" variant="default" size="iconSm" disabled={!text.trim()} aria-label={onStop ? "Send" : effective === "steer" ? "Steer" : running ? "Queue" : "Send"}
                className={cn("min-h-7 min-w-7 rounded-md", text.trim() ? "bg-primary" : "bg-field-hover disabled:opacity-100")}>
                <ArrowUp />
              </Button>
            </div>
          </div>
        </form>
        {(rejected || modelError || (!onStop && (approvalRejected || approvalError))) && (
          <p role="alert" className="px-1 pt-1 text-[11px] text-destructive">
            {rejected ? `The agent did not accept the model ${config.desiredModel ?? ""}: ${rejected}` : modelError ?? (approvalRejected ? `The agent did not accept the approval mode: ${approvalRejected}` : approvalError)}
          </p>
        )}
        <div className="h-2" />
      </div>
    </div>
  );
}
