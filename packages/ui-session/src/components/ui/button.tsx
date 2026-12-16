// shadcn-style button, as a source file that we own.
import { forwardRef, type ButtonHTMLAttributes } from "react";
import { cn } from "../../lib/utils.ts";

const variants = {
  default: "bg-primary text-primary-foreground hover:opacity-90",
  outline: "border border-input bg-transparent hover:bg-accent",
  ghost: "text-muted-foreground hover:bg-accent",
  danger: "bg-danger text-white hover:opacity-90",
  subtle: "bg-muted hover:bg-accent",
} as const;
const sizes = {
  sm: "h-7 px-2.5 text-[13px] gap-1.5",
  md: "h-7 px-2.5 text-[13px] gap-1.5",
  lg: "h-8 px-3 text-[13px] gap-2",
  icon: "h-7 w-7",
  iconSm: "h-7 w-7",
} as const;

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: keyof typeof variants;
  size?: keyof typeof sizes;
}
export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button({ className, variant = "outline", size = "md", type = "button", ...p }, ref) {
  return (
    <button ref={ref} type={type}
      className={cn("inline-flex shrink-0 items-center justify-center rounded-md font-medium whitespace-nowrap transition-colors disabled:pointer-events-none disabled:opacity-50 [&_svg]:size-3.5 [&_svg]:shrink-0", variants[variant], sizes[size], className)}
      {...p} />
  );
});
