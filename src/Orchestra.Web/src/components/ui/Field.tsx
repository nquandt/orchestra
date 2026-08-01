import type { ComponentProps, ReactNode } from 'react';
import { cn } from '../../lib/cn';

const CONTROL =
  'w-full rounded-md border border-input bg-card px-2.5 py-1.5 text-sm text-foreground ' +
  'placeholder:text-muted-foreground/70 transition-colors ' +
  'hover:border-ring/40 focus:border-ring focus:outline-none ' +
  'disabled:cursor-not-allowed disabled:opacity-60';

export function Input({ className, ...props }: ComponentProps<'input'>) {
  return <input className={cn(CONTROL, 'h-8 py-0', className)} {...props} />;
}

export function Textarea({ className, ...props }: ComponentProps<'textarea'>) {
  return <textarea className={cn(CONTROL, 'resize-y', className)} {...props} />;
}

/**
 * A native select, styled to match. Radix Select is available for the cases that
 * need rich option content, but a plain `<select>` keeps native keyboard and
 * mobile behaviour and every current call site is a flat list of strings.
 */
export function Select({ className, ...props }: ComponentProps<'select'>) {
  return <select className={cn(CONTROL, 'h-8 cursor-pointer py-0', className)} {...props} />;
}

export function Label({ className, ...props }: ComponentProps<'label'>) {
  return (
    <label
      className={cn('block text-xs font-medium text-muted-foreground', className)}
      {...props}
    />
  );
}

/** Label + control + optional hint, with the spacing decided once. */
export function Field({
  label,
  hint,
  htmlFor,
  className,
  children,
}: {
  label: string;
  hint?: ReactNode;
  htmlFor?: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={cn('flex flex-col gap-1.5', className)}>
      <Label htmlFor={htmlFor}>{label}</Label>
      {children}
      {hint && <p className="text-xs text-muted-foreground/80">{hint}</p>}
    </div>
  );
}
