import type { ReactNode } from "react";
import { cn } from "../../lib/utils.ts";

export function KeyCap({ children, className, onPrimary = false }: { children: ReactNode; className?: string; onPrimary?: boolean }) {
  return (
    <kbd className={cn(
      "inline-flex h-[18px] min-w-[18px] items-center justify-center rounded border border-input px-1 text-[11px] leading-none font-medium text-faint",
      onPrimary && "border-white/40 text-white",
      className,
    )}>{children}</kbd>
  );
}

export function KeySequence({ keys, className, onPrimary = false }: { keys: readonly ReactNode[]; className?: string; onPrimary?: boolean }) {
  return (
    <span className={cn("inline-flex items-center gap-1", className)}>
      {keys.map((key, index) => (
        <span key={index} className="inline-flex items-center gap-1">
          {index > 0 && <span className="text-[11px] text-faint">then</span>}
          <KeyCap onPrimary={onPrimary}>{key}</KeyCap>
        </span>
      ))}
    </span>
  );
}
