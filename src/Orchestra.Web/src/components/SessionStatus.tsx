export const SESSION_ACTIVE_STATUSES = new Set(['Queued', 'Provisioning', 'Running', 'Paused', 'WaitingHuman']);

export function SessionStatusBadge({ status }: { status: string }) {
  const colors: Record<string, string> = {
    Queued: '#666', Provisioning: '#f59e0b', Running: '#22c55e',
    Paused: '#3b82f6', WaitingHuman: '#f59e0b',
    Completed: '#06b6d4', Failed: '#ef4444', Cancelled: '#888',
  };
  // WaitingHuman is the "agent asked you something" signal — keep it loud.
  const label = status === 'WaitingHuman' ? '🙋 Needs input' : status === 'Paused' ? 'Waiting for you' : status;
  return (
    <span style={{ padding: '2px 8px', borderRadius: 4, backgroundColor: colors[status] || '#666', color: '#fff', fontSize: '0.8rem', fontWeight: status === 'WaitingHuman' ? 700 : 400 }}>
      {label}
    </span>
  );
}
