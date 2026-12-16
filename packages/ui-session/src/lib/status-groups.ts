import type { SessionSummary } from "@orchestra/client-core/types.ts";
import type { StatusState } from "../components/ui/status.tsx";

export type Group = "waiting" | "progress" | "review" | "idle" | "ended";
export const GROUPS: { id: Group; label: string; hint: string }[] = [
  { id: "waiting", label: "Waiting", hint: "An approval, a question, or a failure needs you" },
  { id: "progress", label: "In progress", hint: "A turn runs" },
  { id: "review", label: "Review", hint: "A turn ended and you did not read it" },
  { id: "idle", label: "Idle", hint: "Nothing to do" },
  { id: "ended", label: "Ended", hint: "Read-only sessions" },
];

export function statusPresentation(s: Pick<SessionSummary, "status" | "attention">): { state: StatusState; label: string } {
  if (s.attention === "approval") return { state: "needsYou", label: "Approval" };
  if (s.attention === "input") return { state: "needsYou", label: "Question" };
  if (s.attention === "error") return { state: "failed", label: "Failed" };
  if (s.attention === "review" && s.status === "idle") return { state: "inReview", label: "Review" };

  switch (s.status) {
    case "starting": return { state: "running", label: "Starting" };
    case "running": return { state: "running", label: "Running" };
    case "moving": return { state: "running", label: "Moving" };
    case "idle": return { state: "settled", label: "Idle" };
    case "paused": return { state: "ready", label: "Paused" };
    case "failed": return { state: "failed", label: "Failed" };
    case "archived": return { state: "settled", label: "Ended" };
  }
}

export function groupOf(s: SessionSummary): Group {
  if (s.status === "archived") return "ended";
  const { state } = statusPresentation(s);
  if (state === "needsYou" || state === "failed") return "waiting";
  if (state === "running") return "progress";
  if (state === "inReview" || s.attention === "review") return "review";
  return "idle";
}
