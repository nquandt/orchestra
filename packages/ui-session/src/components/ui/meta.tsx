import { Children, type ReactNode } from "react";
import { cn } from "../../lib/utils.ts";

export function Meta({ parts, className }: { parts: readonly ReactNode[]; className?: string }) {
  const visible = Children.toArray(parts).filter((part) => typeof part !== "string" || part.trim().length > 0);
  return (
    <span className={cn("inline-flex min-w-0 items-center gap-1 whitespace-nowrap text-xs leading-4 text-faint", className)}>
      {visible.map((part, index) => (
        <span key={index} className="inline-flex items-center gap-1">
          {index > 0 && <span aria-hidden="true">·</span>}
          {part}
        </span>
      ))}
    </span>
  );
}
