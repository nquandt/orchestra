import * as TooltipPrimitive from '@radix-ui/react-tooltip';
import type { ComponentProps, ReactNode } from 'react';
import { cn } from '../../lib/cn';

export const TooltipProvider = TooltipPrimitive.Provider;

/**
 * Replaces the bespoke hover-state tooltip `App.tsx` hand-rolled with a
 * `useState` and an absolutely positioned div — that one had no keyboard
 * trigger, no escape handling, and no collision detection at the viewport edge.
 */
export function Tooltip({
  content,
  children,
  side = 'bottom',
  className,
  ...props
}: {
  content: ReactNode;
  children: ReactNode;
  side?: ComponentProps<typeof TooltipPrimitive.Content>['side'];
  className?: string;
} & Omit<ComponentProps<typeof TooltipPrimitive.Root>, 'children'>) {
  if (!content) return <>{children}</>;
  return (
    <TooltipPrimitive.Root {...props}>
      <TooltipPrimitive.Trigger asChild>{children}</TooltipPrimitive.Trigger>
      <TooltipPrimitive.Portal>
        <TooltipPrimitive.Content
          side={side}
          sideOffset={6}
          collisionPadding={8}
          className={cn(
            'z-50 max-w-xs rounded-md border border-border bg-popover px-2.5 py-1.5',
            'text-xs text-popover-foreground shadow-xl',
            className,
          )}
        >
          {content}
        </TooltipPrimitive.Content>
      </TooltipPrimitive.Portal>
    </TooltipPrimitive.Root>
  );
}
