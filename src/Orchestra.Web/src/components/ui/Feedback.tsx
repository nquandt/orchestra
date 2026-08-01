import { Loader2 } from 'lucide-react';
import type { ComponentProps, ReactNode } from 'react';
import { cn } from '../../lib/cn';

export function Spinner({ className, ...props }: ComponentProps<typeof Loader2>) {
  return <Loader2 className={cn('size-4 animate-spin', className)} {...props} />;
}

/** "Loading…" with a spinner, for a whole panel that has nothing to show yet. */
export function LoadingState({ label = 'Loading…', className }: { label?: string; className?: string }) {
  return (
    <div
      className={cn(
        'flex items-center justify-center gap-2 py-12 text-sm text-muted-foreground',
        className,
      )}
    >
      <Spinner />
      {label}
    </div>
  );
}

/**
 * The nothing-here state. Worth a component because the old pages rendered an
 * empty list as literally nothing, which is indistinguishable from a failed
 * fetch — and several of those fetches were `.catch(() => undefined)`.
 */
export function EmptyState({
  icon,
  title,
  description,
  action,
  className,
}: {
  icon?: ReactNode;
  title: string;
  description?: ReactNode;
  action?: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        'flex flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-border px-6 py-14 text-center',
        className,
      )}
    >
      {icon && <div className="text-muted-foreground/60 [&_svg]:size-7">{icon}</div>}
      <div className="text-sm font-medium">{title}</div>
      {description && (
        <div className="max-w-md text-xs text-muted-foreground">{description}</div>
      )}
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}
