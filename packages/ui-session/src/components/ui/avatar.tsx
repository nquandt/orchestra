import { cn } from "../../lib/utils.ts";

export type AvatarKind = "person" | "agent";
export type AvatarSize = "sm" | "md" | "lg";

const sizes: Record<AvatarSize, { box: string; radius: string; spark: string }> = {
  sm: { box: "size-4 text-[9px]", radius: "rounded-[4px]", spark: "size-2.5" },
  md: { box: "size-5 text-[10px]", radius: "rounded-[5px]", spark: "size-3" },
  lg: { box: "size-8 text-xs", radius: "rounded-lg", spark: "size-[18px]" },
};
export function Avatar({ kind, initials, size = "md", label, className }: {
  kind: AvatarKind;
  initials?: string;
  size?: AvatarSize;
  label?: string;
  className?: string;
}) {
  const accessible = label !== undefined;
  return (
    <span
      role={accessible ? "img" : undefined}
      aria-label={label}
      aria-hidden={accessible ? undefined : true}
      className={cn(
        "inline-flex shrink-0 items-center justify-center bg-muted font-medium text-muted-foreground",
        kind === "person" ? "rounded-full" : sizes[size].radius,
        sizes[size].box,
        className,
      )}
    >
      {kind === "agent" ? (
        <svg className={cn("shrink-0", sizes[size].spark)} viewBox="0 0 24 24" aria-hidden="true">
          <path d="M12 2.5 14.4 9.6 21.5 12 14.4 14.4 12 21.5 9.6 14.4 2.5 12 9.6 9.6Z" fill="currentColor" />
        </svg>
      ) : initials}
    </span>
  );
}
