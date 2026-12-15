// One QueryClient for the app (the setup of Footing web and Agent Plane web): answers stay fresh 30 s, then show at once
// and load again in the background (also when the window gets the focus). The cache is kept in IndexedDB for each
// person, 24 hours at most.
import { QueryClient, type QueryCacheNotifyEvent } from "@tanstack/react-query";
import { createAsyncStoragePersister } from "@tanstack/query-async-storage-persister";
import { persistQueryClientRestore, persistQueryClientSubscribe, type Persister } from "@tanstack/react-query-persist-client";
import { del, get, set } from "idb-keyval";
import type { LeadThread } from "@orchestra/orchestra-contract";
import { ApiFailure } from "./api.ts";
import { patchThread, shouldPersistQuery } from "./cache.ts";
import { cacheBuster, keys, persistKey } from "./query-keys.ts";

export const MAX_AGE_MS = 24 * 60 * 60 * 1000;
export const STALE_MS = 30_000;

export function createQueryClient(): QueryClient {
  const client = new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: STALE_MS,
        refetchOnWindowFocus: true,
        // A persisted answer must outlive the persister's maxAge, or it is gone before it is restored.
        gcTime: MAX_AGE_MS,
        // One more try, but not for a refusal (4xx): it does not get better on a second try.
        retry: (count, error) => !(error instanceof ApiFailure && error.status >= 400 && error.status < 500) && count < 1,
      },
    },
  });
  client.getQueryCache().subscribe((event) => syncThreads(client, event));
  return client;
}

/**
 * The sidebar reads a project's chat list; the chat page reads the chat. A fetch of one writes into the other, so the
 * sidebar row and the header of a chat show the same record (and thus the same state word).
 */
function syncThreads(client: QueryClient, event: QueryCacheNotifyEvent): void {
  if (event.type !== "updated" || event.action.type !== "success" || event.action.manual) return;
  const [resource, id, part] = event.query.queryKey as readonly unknown[];
  if (resource === "thread" && part === "detail" && typeof id === "string") {
    const thread = event.query.state.data as LeadThread | undefined;
    if (!thread) return;
    client.setQueryData<LeadThread[]>(keys.threads(thread.projectId), (list) => list ? patchThread(list, thread.id, thread) : list);
  } else if (resource === "threads" && typeof id === "string") {
    for (const thread of (event.query.state.data as LeadThread[] | undefined) ?? []) {
      const key = keys.thread(thread.id);
      const cached = client.getQueryState<LeadThread>(key);
      // Only a chat that the cache has, and only when the list is the newer answer.
      if (cached?.data && cached.dataUpdatedAt <= event.query.state.dataUpdatedAt) {
        client.setQueryData<LeadThread>(key, thread, { updatedAt: event.query.state.dataUpdatedAt });
      }
    }
  }
}

/** The IndexedDB store of the cache (idb-keyval: one value for each key). */
const idbStorage = {
  getItem: (key: string) => get<string>(key).then((value) => value ?? null),
  setItem: (key: string, value: string) => set(key, value),
  removeItem: (key: string) => del(key),
};

let persister: Persister | null = null;
let stopPersisting: (() => void) | null = null;

/**
 * Restores the person's cache from IndexedDB (before the first render, so that a page shows its last data at once),
 * then keeps it there. A failure of IndexedDB (a private window) leaves the cache in memory only.
 */
export async function startPersistence(client: QueryClient, person: string, appVersion: string): Promise<void> {
  stopPersisting?.();
  persister = createAsyncStoragePersister({ storage: idbStorage, key: persistKey(person), throttleTime: 1000 });
  const options = {
    queryClient: client,
    persister,
    maxAge: MAX_AGE_MS,
    buster: cacheBuster(appVersion, person),
    dehydrateOptions: { shouldDehydrateQuery: shouldPersistQuery, shouldDehydrateMutation: () => false },
  };
  try {
    await persistQueryClientRestore(options);
  } catch {
    // The restore removes a stored cache that it cannot read; the app starts with an empty cache.
  }
  stopPersisting = persistQueryClientSubscribe(options);
}

/** At sign-out: no data of the person stays in memory or in IndexedDB. */
export async function clearPersistedCache(client: QueryClient): Promise<void> {
  stopPersisting?.();
  stopPersisting = null;
  client.clear();
  await Promise.resolve(persister?.removeClient()).catch(() => {});
}
