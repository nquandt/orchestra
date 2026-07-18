import type { PipelineEvent } from "@orchestra/pipeline";
import type { TranscriptState } from "@orchestra/agent-client";

import { runCommitPreflightValidation, yieldForTui, commitFromTui } from "./commit.js";
import { runPipeline as runPipelineBase } from "@orchestra/pipeline";

export type CancelableTuiOpStatus = {
  label: string;
  /** True while operation is still running. */
  inFlight: boolean;
};

export async function runCommitWithAbort(opts: {
  transcript: TranscriptState;
  cwd?: string;
  model?: string;
  prefix?: string;
  force?: boolean;
  quick?: boolean;
  sessionGoal?: string;
  noValidate?: boolean;
  signal: AbortSignal;
  onCancel?: () => void;
  onEvent?: (event: PipelineEvent) => void;
  onStatus?: (s: CancelableTuiOpStatus | null) => void;
}): Promise<{ sha: string; message: string }> {
  const { signal } = opts;

  const abortIfNeeded = () => {
    if (signal.aborted) {
      opts.onCancel?.();
      throw new DOMException("Aborted", "AbortError");
    }
  };

  const setStatus = (s: CancelableTuiOpStatus | null) => opts.onStatus?.(s);

  abortIfNeeded();

  if (!opts.noValidate) {
    setStatus({ label: "validate", inFlight: true });
    await yieldForTui();
    const preflight = await runCommitPreflightValidation({
      cwd: opts.cwd,
      onEvent: opts.onEvent,
    });

    abortIfNeeded();

    if (preflight.skipped) {
      opts.onEvent?.({
        type: "pipeline.step.output",
        workflow: "validate",
        context: "sandbox",
        stepId: "preflight",
        output: preflight.message,
        success: true,
      });
    } else if (preflight.success) {
      setStatus(null);
    } else {
      setStatus(null);
      throw new Error(preflight.message);
    }

    setStatus(null);
  }

  setStatus({ label: "commit", inFlight: true });
  await yieldForTui();

  // commitFromTui currently doesn't accept abort. We at least stop before staging/AI
  // by checking signal; downstream could still be running, but UI will treat it aborted.
  abortIfNeeded();

  const cfg = await commitFromTui({
    quick: opts.quick,
    transcript: opts.transcript,
    prefix: opts.prefix,
    cwd: opts.cwd,
    sessionGoal: opts.sessionGoal,
    model: opts.model,
    force: opts.force,
  });

  setStatus(null);
  return cfg;
}

export async function runPipelineWithAbort(opts: {
  workflow: string;
  repoDir: string;
  context: string;
  onEvent?: (event: PipelineEvent) => void;
  signal: AbortSignal;
}): Promise<Awaited<ReturnType<typeof runPipelineBase>>> {
  // @orchestra/pipeline doesn't currently accept AbortSignal in this repo slice;
  // we still gate before/after and rely on underlying timeouts.
  if (opts.signal.aborted) throw new DOMException("Aborted", "AbortError");
  const result = await runPipelineBase({
    workflow: opts.workflow as any,
    repoDir: opts.repoDir as any,
    context: opts.context as any,
    onEvent: opts.onEvent as any,
  });
  if (opts.signal.aborted) throw new DOMException("Aborted", "AbortError");
  return result;
}
