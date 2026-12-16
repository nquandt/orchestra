import type { ReactNode } from "react";
import { ChevronDown, X, type LucideIcon } from "lucide-react";
import { cn } from "../../lib/utils.ts";
import { Menu } from "./menu.tsx";

type FilterButtonProps = {
  label: string;
  icon: LucideIcon;
  children: (close: () => void) => ReactNode;
  className?: string;
  menuClassName?: string;
} & ({ value: string; onClear: () => void } | { value?: undefined; onClear?: never });

export function FilterButton({ label, icon: Icon, value, onClear, children, className, menuClassName }: FilterButtonProps) {
  const isSet = value !== undefined;
  return (
    <Menu align="start" className={menuClassName}
      trigger={({ open, toggle }) => (
        <span className="inline-flex items-center">
          <button
            type="button"
            aria-haspopup="menu"
            aria-expanded={open}
            onClick={toggle}
            className={cn(
              "inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-[13px] font-medium text-muted-foreground hover:bg-accent",
              isSet && "text-foreground",
              className,
            )}
          >
            <Icon className="size-3.5 shrink-0" />
            <span>{isSet ? `${label}: ${value}` : label}</span>
            <ChevronDown className="size-3 shrink-0 text-faint" />
          </button>
          {isSet && onClear && (
            <button
              type="button"
              aria-label={`Clear ${label} filter`}
              onClick={onClear}
              className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              <X className="size-3" />
            </button>
          )}
        </span>
      )}
    >
      {children}
    </Menu>
  );
}
