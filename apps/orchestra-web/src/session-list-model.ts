import type { LeadThread } from "@orchestra/orchestra-contract";

export type LeadThreadStatus = "Needs you" | "Failed" | "Running" | "Idle";

export function leadThreadStatus(thread: LeadThread): LeadThreadStatus {
  if (thread.openRequests.length > 0 || thread.children.some((child) => child.state === "proposed" || child.openRequests.length > 0)) {
    return "Needs you";
  }
  if (thread.children.some((child) => child.state === "failed")) return "Failed";
  if (thread.state === "starting" || thread.state === "open" || thread.children.some((child) => child.state === "approved" || child.state === "running")) {
    return "Running";
  }
  return "Idle";
}

export function orderLeadThreads(threads: readonly LeadThread[]): LeadThread[] {
  return [...threads].sort((a, b) => {
    const aNeedsYou = leadThreadStatus(a) === "Needs you";
    const bNeedsYou = leadThreadStatus(b) === "Needs you";
    if (aNeedsYou !== bNeedsYou) return aNeedsYou ? -1 : 1;
    const aActivity = Date.parse(a.lastActivityAt);
    const bActivity = Date.parse(b.lastActivityAt);
    return (Number.isFinite(bActivity) ? bActivity : 0) - (Number.isFinite(aActivity) ? aActivity : 0);
  });
}
