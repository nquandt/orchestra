import { QueryClient } from '@tanstack/react-query';
import { ApiError } from '../services/api';

/**
 * How long polled list data stays fresh. Short, because the whole product is
 * "watch an agent work" — but not zero, so two components mounting the same
 * query do not each fire a request.
 */
export const POLL_MS = 5000;

/**
 * ------------------------------------------------------------------------
 * DO NOT REMOVE `refetchIntervalInBackground: false`, AND DO NOT SET IT TRUE.
 * ------------------------------------------------------------------------
 *
 * This is a **cost control**, not an optimisation, and it is the one property of
 * the hand-rolled `usePolling` hook that had to survive its replacement.
 *
 * An idle background tab used to poll every 5 seconds for as long as it was left
 * open. That kept the API warm and hit Azure SQL continuously — against a
 * serverless database that is billed for staying awake and is configured to
 * auto-pause precisely so it does not. A forgotten tab was a standing bill.
 *
 * `false` is also the library default. It is set explicitly here anyway, because
 * a default is silent: a future "let's keep the data fresh" change would flip
 * this back on with nothing to argue against and no failure to notice. The
 * failure mode is a cloud invoice, which no test will ever catch.
 *
 * React Query's focus manager keys on `visibilitychange`, which is the same
 * signal `usePolling` used, so the behaviour is equivalent and not merely
 * similar.
 */
export function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        refetchIntervalInBackground: false,
        refetchOnWindowFocus: true,
        staleTime: 2000,
        // A 404 is an answer, not a fault: the row is not readable and retrying
        // will not change that. Same for 403. Retrying either just delays the
        // moment the user is told, and multiplies an audited refusal.
        retry: (failureCount, error) =>
          error instanceof ApiError && (error.isNotFound || error.isForbidden)
            ? false
            : failureCount < 2,
      },
    },
  });
}
