import { AlertTriangle, Info, X, XCircle } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from '../../lib/cn';
import { Button } from './Button';

const TONE = {
  error: { cls: 'border-destructive/40 bg-destructive/10 text-destructive', Icon: XCircle },
  warning: { cls: 'border-warning/40 bg-warning/10 text-warning', Icon: AlertTriangle },
  info: { cls: 'border-info/40 bg-info/10 text-info', Icon: Info },
} as const;

/**
 * In-page failure reporting — the `alert()` replacement.
 *
 * `alert()` was worse than ugly: it is modal, so it stopped the transcript
 * rendering behind it, and it disappears on dismiss, so the text of the failure
 * was gone the moment you clicked OK. An inline banner keeps the message on
 * screen next to the thing that failed, which is where you need it while you
 * decide what to do about it.
 */
export function Alert({
  tone = 'error',
  title,
  children,
  onDismiss,
  className,
}: {
  tone?: keyof typeof TONE;
  title?: string;
  children?: ReactNode;
  onDismiss?: () => void;
  className?: string;
}) {
  const { cls, Icon } = TONE[tone];
  return (
    <div
      role={tone === 'error' ? 'alert' : 'status'}
      className={cn('flex items-start gap-2 rounded-lg border px-3 py-2 text-sm', cls, className)}
    >
      <Icon className="mt-0.5 size-4 shrink-0" />
      <div className="min-w-0 flex-1 break-words">
        {title && <div className="font-medium">{title}</div>}
        {children && <div className={cn(title && 'mt-0.5', 'opacity-90')}>{children}</div>}
      </div>
      {onDismiss && (
        <Button
          variant="ghost"
          size="icon-sm"
          onClick={onDismiss}
          aria-label="Dismiss"
          className="-mr-1 -mt-0.5 shrink-0 text-current hover:bg-current/10"
        >
          <X />
        </Button>
      )}
    </div>
  );
}
