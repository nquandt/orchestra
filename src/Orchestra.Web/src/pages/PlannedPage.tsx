import { Construction } from 'lucide-react';
import { EmptyState, PageHeader } from '../components/ui';

/**
 * A home for a surface access-control phase 8 still owes (WQ-04).
 *
 * The owner scoped this work as visual, so these are not built here. They get a
 * route and a nav entry anyway so they land as pages later instead of as three
 * more top-level tabs, and so a person looking for team management finds an
 * answer rather than nothing.
 *
 * These pages make **no API call**, on purpose. The real audit log is readable
 * only by a team owner, so a page that fetched it would 403 for most of the
 * people who can see the nav entry — offering a control that can only fail is
 * the exact pattern the rest of this redesign is careful to avoid.
 */
export function PlannedPage({
  title,
  description,
  cli,
}: {
  title: string;
  description: string;
  cli: string;
}) {
  return (
    <>
      <PageHeader title={title} description="Not built yet" />
      <EmptyState
        icon={<Construction />}
        title={`${title} is not in the portal yet`}
        description={
          <>
            <p>{description}</p>
            <p className="mt-2">
              It is available today through the CLI:{' '}
              <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-foreground">
                {cli}
              </code>
            </p>
          </>
        }
      />
    </>
  );
}

export function TeamsPage() {
  return (
    <PlannedPage
      title="Teams"
      description="Team membership and roles decide who can read what inside your tenant. Sharing an individual session stays where it is — on the session — because it is deliberately not an administrative power."
      cli="orca team members <teamId>"
    />
  );
}

export function AuditPage() {
  return (
    <PlannedPage
      title="Audit"
      description="Every grant, share and visibility change is recorded. Reading the log requires ownership of the team it belongs to."
      cli="orca audit"
    />
  );
}

export function AgentsPage() {
  return (
    <PlannedPage
      title="Agents"
      description="Agent declarations, capability grants and spend limits. Note that no SpendLimits rows are seeded by default, so no budget cap is being enforced anywhere yet — the enforcement path is live and has nothing to enforce."
      cli="orca agent list"
    />
  );
}
