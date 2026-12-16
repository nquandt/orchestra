import type { HTMLAttributes, ReactNode } from "react";
import { cn } from "../../lib/utils.ts";

export type TagHue = "teal" | "pink" | "neutral";

const hues: Record<TagHue, string> = {
  teal: "text-tag-teal",
  pink: "text-tag-pink",
  neutral: "text-muted-foreground",
};

export function Tag({ children, hue = "neutral", className, ...props }: HTMLAttributes<HTMLSpanElement> & { children: ReactNode; hue?: TagHue }) {
  return (
    <span className={cn("inline-flex flex-none items-center gap-[5px] whitespace-nowrap text-xs leading-4", hues[hue], className)} {...props}>
      <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-current" />
      {children}
    </span>
  );
}
