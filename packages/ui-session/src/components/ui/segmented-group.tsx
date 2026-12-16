import { useRef, type KeyboardEvent, type ReactNode } from "react";
import { cn } from "../../lib/utils.ts";

export interface SegmentOption {
  value: string;
  label: string;
  count?: number;
  icon?: ReactNode;
  disabled?: boolean;
}

export interface SegmentedGroupProps {
  options: readonly SegmentOption[];
  value: string;
  onChange: (value: string) => void;
  "aria-label": string;
  className?: string;
}

export function SegmentedGroup({ options, value, onChange, "aria-label": ariaLabel, className }: SegmentedGroupProps) {
  const buttons = useRef<Array<HTMLButtonElement | null>>([]);
  const selectedIndex = options.findIndex((option) => option.value === value && !option.disabled);
  const tabIndex = selectedIndex >= 0 ? selectedIndex : options.findIndex((option) => !option.disabled);

  const focusOption = (from: number, step: number) => {
    for (let offset = 1; offset <= options.length; offset++) {
      const next = (from + step * offset + options.length) % options.length;
      const option = options[next];
      if (option && !option.disabled) {
        onChange(option.value);
        buttons.current[next]?.focus();
        return;
      }
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
      event.preventDefault();
      focusOption(index, -1);
    } else if (event.key === "ArrowRight" || event.key === "ArrowDown") {
      event.preventDefault();
      focusOption(index, 1);
    } else if (event.key === "Home" || event.key === "End") {
      event.preventDefault();
      const order = event.key === "Home" ? options : [...options].reverse();
      const option = order.find((candidate) => !candidate.disabled);
      if (option) {
        const next = options.indexOf(option);
        onChange(option.value);
        buttons.current[next]?.focus();
      }
    }
  };

  return (
    <div role="radiogroup" aria-label={ariaLabel} className={cn("inline-flex h-7 items-center gap-0.5 rounded-md border border-border bg-field p-0.5", className)}>
      {options.map((option, index) => {
        const selected = option.value === value;
        return (
          <button
            key={option.value}
            ref={(element) => { buttons.current[index] = element; }}
            type="button"
            role="radio"
            aria-checked={selected}
            disabled={option.disabled}
            tabIndex={index === tabIndex ? 0 : -1}
            onClick={() => onChange(option.value)}
            onKeyDown={(event) => onKeyDown(event, index)}
            className={cn(
              "inline-flex h-[22px] items-center gap-1.5 rounded px-2.5 text-xs font-medium whitespace-nowrap text-muted-foreground disabled:cursor-not-allowed disabled:opacity-50",
              "[&_svg]:size-3.5 [&_svg]:shrink-0",
              selected && "bg-segment-on text-foreground shadow-[0_0_0_1px_var(--color-input),0_1px_1px_rgba(16,18,24,0.04)] dark:shadow-none",
            )}
          >
            {option.icon}
            <span className="label-stable" data-text={option.label}>{option.label}</span>
            {option.count !== undefined && <span className={cn("text-[11px] font-normal tabular-nums", selected ? "text-muted-foreground" : "text-faint")}>{option.count}</span>}
          </button>
        );
      })}
    </div>
  );
}
