import { Cloud, Container } from "lucide-react";
import type { Attention, Backend, SessionStatus } from "@orchestra/client-core/types.ts";
import { Status } from "./ui/status.tsx";
import { cn } from "../lib/utils.ts";
import { groupOf, GROUPS, statusPresentation, type Group } from "../lib/status-groups.ts";
export { groupOf, GROUPS, type Group };

/** Compatibility adapter for Sand session states, rendered with the shared v4.4 Status. */
export function StatusBadge({ status, attention, className }: { status: SessionStatus; attention: Attention; className?: string }) {
  const presentation = statusPresentation({ status, attention });
  return <Status state={presentation.state} label={presentation.label} className={className} />;
}

export function BackendLabel({ backend, className }: { backend: Backend; className?: string }) {
  const Icon = backend.kind === "azure" ? Cloud : Container;
  return (
    <span className={cn("inline-flex min-w-0 items-center gap-1", className)} title={`${backend.kind} ${backend.label}`}>
      <Icon className="size-3 shrink-0" />
      <span className="truncate">{backend.kind === "azure" ? "Azure" : "Docker"} · {backend.label}</span>
    </span>
  );
}
