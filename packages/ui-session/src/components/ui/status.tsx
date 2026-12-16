import type { HTMLAttributes } from "react";
import { cn } from "../../lib/utils.ts";

export type StatusState = "needsYou" | "running" | "inReview" | "done" | "failed" | "ready" | "proposed" | "settled";

const labels: Record<StatusState, string> = {
  needsYou: "Needs you",
  running: "Running",
  inReview: "In review",
  done: "Done",
  failed: "Failed",
  ready: "Ready",
  proposed: "Proposed",
  settled: "Settled",
};

const colors: Record<StatusState, string> = {
  needsYou: "text-warn",
  running: "text-info",
  inReview: "text-violet",
  done: "text-ok",
  failed: "text-danger",
  ready: "text-muted-foreground",
  proposed: "text-faint",
  settled: "text-faint",
};

export interface StatusProps extends Omit<HTMLAttributes<HTMLSpanElement>, "color"> {
  state: StatusState;
  label?: string;
  /** Only the 14 px state glyph, for the start of a row. */
  glyphOnly?: boolean;
}

export function Status({ state, label = labels[state], glyphOnly = false, className, ...props }: StatusProps) {
  if (glyphOnly) {
    return (
      <span role="img" aria-label={label} className={cn("inline-flex shrink-0 items-center justify-center", colors[state], className)} {...props}>
        <StatusGlyph state={state} size={14} />
      </span>
    );
  }
  return (
    <span className={cn("inline-flex items-center gap-1.5 whitespace-nowrap text-xs leading-4 font-medium", colors[state], className)} {...props}>
      <StatusGlyph state={state} size={12} />
      <span>{label}</span>
    </span>
  );
}

function StatusGlyph({ state, size }: { state: StatusState; size: 12 | 14 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 12 12" aria-hidden="true" className="shrink-0">
      {state === "needsYou" && <circle cx="6" cy="6" r="3" fill="currentColor" />}
      {state === "running" && <>
        <circle cx="6" cy="6" r="4.75" fill="none" stroke="currentColor" strokeWidth="1.5" />
        <path d="M6 1.25a4.75 4.75 0 0 1 0 9.5" fill="none" stroke="currentColor" strokeWidth="2.5" />
      </>}
      {state === "inReview" && <>
        <circle cx="6" cy="6" r="4.75" fill="none" stroke="currentColor" strokeWidth="1.5" />
        <path d="M6 1.25a4.75 4.75 0 1 1-4.75 4.75" fill="none" stroke="currentColor" strokeWidth="2.5" />
      </>}
      {state === "done" && <>
        <circle cx="6" cy="6" r="4.75" fill="none" stroke="currentColor" strokeWidth="1.5" />
        <path d="m3.9 6.1 1.4 1.4L8.2 4.5" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
      </>}
      {state === "failed" && <>
        <circle cx="6" cy="6" r="4.75" fill="none" stroke="currentColor" strokeWidth="1.5" />
        <path d="m4.2 4.2 3.6 3.6m0-3.6L4.2 7.8" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
      </>}
      {state === "ready" && <circle cx="6" cy="6" r="4.75" fill="none" stroke="currentColor" strokeWidth="1.5" />}
      {state === "proposed" && <circle cx="6" cy="6" r="4.75" fill="none" stroke="currentColor" strokeWidth="1.5" strokeDasharray="1.5 1.5" />}
      {state === "settled" && <>
        <circle cx="6" cy="6" r="4.75" fill="none" stroke="currentColor" strokeWidth="1.5" />
        <path d="M4 6h4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
      </>}
    </svg>
  );
}
