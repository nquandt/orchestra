import { Link } from '@tanstack/react-router';
import { Ban, FileQuestion, TriangleAlert } from 'lucide-react';
import { Button, EmptyState, PageHeader } from '../components/ui';
import { ApiError } from '../services/api';

/** An unmatched URL. Nothing to do with authorization — no resource was asked for. */
export function NotFoundPage() {
  return (
    <>
      <PageHeader title="Page not found" />
      <EmptyState
        icon={<FileQuestion />}
        title="There is no page at this address"
        action={
          <Button asChild variant="outline">
            <Link to="/sessions">Go to Sessions</Link>
          </Button>
        }
      />
    </>
  );
}

export function RouteErrorPage({ error }: { error: Error }) {
  return (
    <>
      <PageHeader title="Something went wrong" />
      <EmptyState
        icon={<TriangleAlert />}
        title="This page failed to load"
        description={error.message}
        action={
          <Button variant="outline" onClick={() => window.location.reload()}>
            Reload
          </Button>
        }
      />
    </>
  );
}

/**
 * The 404/403 seam, rendered.
 *
 * ADR-18 decision 4 makes this split load-bearing, and it only means anything if
 * the client preserves it:
 *
 * - **404** — not readable. The API declines to say whether the row exists,
 *   because confirming existence is itself the leak. So the copy here must never
 *   contain the words "permission", "access" or "allowed": telling someone they
 *   lack access to something is telling them it exists, which hands back exactly
 *   what the server worked to withhold. It says "not found", and it offers the
 *   one genuinely useful alternative explanation — that a remote session id and
 *   an autonomous job id look identical and live on different pages.
 *
 * - **403** — readable, but this action is not permitted. Saying so plainly is
 *   safe *because* the server already confirmed readability, and it is the more
 *   useful answer: the user can go and ask for the right role.
 *
 * Nothing fails loudly if these two are collapsed into one "request failed",
 * which is why they are one component rather than a decision re-made per page.
 */
export function AccessErrorState({
  error,
  kind,
  notFoundHint,
}: {
  error: unknown;
  /** "session" | "job" | … — used in the copy. */
  kind: string;
  notFoundHint?: React.ReactNode;
}) {
  const forbidden = error instanceof ApiError && error.isForbidden;

  if (forbidden) {
    return (
      <EmptyState
        icon={<Ban />}
        title={`You do not have permission to do that`}
        description={
          <>
            You can see this {kind}, but this action needs a role you have not been
            granted. Ask its owner if you need it.
          </>
        }
      />
    );
  }

  return (
    <EmptyState
      icon={<FileQuestion />}
      title={`${kind[0].toUpperCase()}${kind.slice(1)} not found`}
      description={notFoundHint}
    />
  );
}
