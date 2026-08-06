import { Check, CircleDashed, ListChecks, Loader2 } from 'lucide-react';
import { cn } from '../../lib/cn';
import { Button, EmptyState } from '../ui';
import type { PlanEntry } from '../../hooks/useSessionPlan';

const STATUS_META: Record<
  PlanEntry['status'],
  { icon: typeof Check; label: string; className: string }
> = {
  completed: { icon: Check, label: 'Done', className: 'text-emerald-600 dark:text-emerald-400' },
  in_progress: { icon: Loader2, label: 'In progress', className: 'text-blue-600 dark:text-blue-400' },
  pending: { icon: CircleDashed, label: 'Pending', className: 'text-muted-foreground' },
};

const PRIORITY_LABEL: Record<PlanEntry['priority'], string> = {
  high: 'High',
  medium: 'Medium',
  low: 'Low',
};

/**
 * The agent's current plan.
 *
 * Whole-list replacement: each `harness.plan` supersedes the last entirely, so this
 * renders `entries` as given and never merges. That is what makes a late-joining
 * browser show the same plan as one that watched it being written.
 */
export function PlanPane({
  entries,
  mode,
  canBuild,
  onBuild,
}: {
  entries: PlanEntry[] | null;
  mode: string | null;
  /** False for a viewer, an ended session, or while a turn is in flight. */
  canBuild: boolean;
  onBuild: (opts: { fresh: boolean }) => void;
}) {
  if (!entries || entries.length === 0) {
    return (
      <EmptyState
        icon={<ListChecks />}
        title="No plan yet"
        description={
          mode === 'plan'
            ? 'The agent is investigating. Its plan will appear here as soon as it publishes one, and will update in place as the plan changes.'
            : 'Switch the session to Plan mode and ask for a plan. The agent will investigate without changing anything, then publish its steps here.'
        }
      />
    );
  }

  const done = entries.filter((e) => e.status === 'completed').length;

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="plan-pane">
      <div className="min-h-0 flex-1 overflow-auto">
        <div className="flex items-center justify-between border-b border-border px-3 py-2">
          <p className="text-xs font-medium text-muted-foreground">
            {entries.length} step{entries.length === 1 ? '' : 's'}
          </p>
          <p className="text-xs tabular-nums text-muted-foreground">
            {done}/{entries.length} done
          </p>
        </div>

        <ol className="divide-y divide-border">
        {entries.map((entry, index) => {
          const meta = STATUS_META[entry.status] ?? STATUS_META.pending;
          const Icon = meta.icon;
          return (
            // Index as key is correct here and only here: the list is replaced wholesale
            // on every update and entries carry no stable id, so position IS the identity.
            <li key={index} className="flex items-start gap-2.5 px-3 py-2.5" data-testid="plan-entry">
              <Icon
                className={cn(
                  'mt-0.5 size-4 shrink-0',
                  meta.className,
                  entry.status === 'in_progress' && 'animate-spin',
                )}
                aria-label={meta.label}
              />
              <div className="min-w-0 flex-1">
                <p
                  className={cn(
                    'text-sm',
                    entry.status === 'completed' && 'text-muted-foreground line-through',
                  )}
                >
                  {entry.content}
                </p>
                {entry.priority !== 'medium' && (
                  <p className="mt-0.5 text-[11px] text-muted-foreground">
                    {PRIORITY_LABEL[entry.priority]} priority
                  </p>
                )}
              </div>
            </li>
          );
        })}
        </ol>
      </div>

      {canBuild && (
        <div className="flex gap-2 border-t border-border px-3 py-2">
          <Button size="sm" variant="default" onClick={() => onBuild({ fresh: true })}>
            Build
          </Button>
          <Button size="sm" variant="secondary" onClick={() => onBuild({ fresh: false })}>
            Build (keep context)
          </Button>
        </div>
      )}
    </div>
  );
}
