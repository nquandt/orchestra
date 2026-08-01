import { Badge, type BadgeProps } from './ui';

export const SESSION_ACTIVE_STATUSES = new Set([
  'Queued',
  'Provisioning',
  'Running',
  'Paused',
  'WaitingHuman',
]);

/**
 * Status → tone. Previously a map of eight raw hex values re-derived here and
 * partially duplicated in `Dashboard`; now it maps onto the semantic tokens, so
 * "running" is the same green everywhere it appears.
 */
const TONE: Record<string, BadgeProps['variant']> = {
  Queued: 'outline',
  Provisioning: 'warning',
  Running: 'success',
  Paused: 'info',
  WaitingHuman: 'warning',
  Completed: 'info',
  Failed: 'destructive',
  Cancelled: 'default',
};

export function SessionStatusBadge({ status }: { status: string }) {
  // WaitingHuman is the "an agent has asked you something and is blocked" signal.
  // It is the one status a human must not scroll past, so it keeps its emphasis.
  const label =
    status === 'WaitingHuman' ? '🙋 Needs input' : status === 'Paused' ? 'Waiting for you' : status;
  return (
    <Badge variant={TONE[status] ?? 'default'} className={status === 'WaitingHuman' ? 'font-bold' : undefined}>
      {label}
    </Badge>
  );
}
