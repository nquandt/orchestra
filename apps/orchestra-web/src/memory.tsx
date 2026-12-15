import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { ProjectMemoryEntry } from "@orchestra/orchestra-contract";
import { EmptyState } from "@orchestra/ui-session/components/app-state.tsx";
import { Button } from "@orchestra/ui-session/components/ui/button.tsx";
import { describe, type OrchestraApi } from "./api.ts";
import { loadOlderMemory, memoryQuery } from "./queries.ts";

/** The entries of the project memory, newest first. */
export function MemoryEntries({ entries }: { entries: ProjectMemoryEntry[] }) {
  return (
    <ol className="divide-y rounded-md border">
      {entries.map((entry) => <li key={entry.id} className="flex flex-col gap-1 px-3 py-2 text-xs">
        <p className="whitespace-pre-wrap">{entry.text}</p>
        <p className="text-muted-foreground">{entry.author} · {new Date(entry.createdAt).toLocaleString()} · session <span className="font-mono">{entry.sessionId}</span></p>
      </li>)}
      {entries.length === 0 && <li className="px-3 py-2"><EmptyState className="text-left text-xs">No memory yet. Agents add entries with the memory_add tool.</EmptyState></li>}
    </ol>
  );
}

/** The project memory section of the project page: the notes that agents keep for later sessions. */
export function ProjectMemory({ api, projectId }: { api: OrchestraApi; projectId: string }) {
  const queryClient = useQueryClient();
  // The newest page and every older page read so far, in one cache entry: a second visit shows them at once.
  const memory = useQuery(memoryQuery(api, projectId));
  const [olderError, setOlderError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const entries = memory.data?.items ?? null;
  const next = memory.data?.next ?? null;
  const error = olderError ?? (memory.error && !memory.data ? describe(memory.error) : null);

  const loadOlder = async (before: string) => {
    setBusy(true);
    try {
      await loadOlderMemory(queryClient, api, projectId, before);
      setOlderError(null);
    } catch (failure) {
      setOlderError(describe(failure));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="flex flex-col gap-2">
      <h2 className="text-sm font-semibold">Project memory</h2>
      <p className="text-xs text-muted-foreground">Notes that agents keep for later sessions of this project. A lead reads them with memory_list.</p>
      {error && <p role="alert" className="text-xs text-danger">{error}</p>}
      {entries && <MemoryEntries entries={entries} />}
      {next && <div><Button size="sm" variant="outline" disabled={busy} onClick={() => void loadOlder(next)}>Show older entries</Button></div>}
    </section>
  );
}
