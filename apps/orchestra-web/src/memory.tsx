import { useCallback, useEffect, useState } from "react";
import type { ProjectMemoryEntry } from "@orchestra/orchestra-contract";
import { EmptyState } from "@orchestra/ui-session/components/app-state.tsx";
import { Button } from "@orchestra/ui-session/components/ui/button.tsx";
import { describe, type OrchestraApi } from "./api.ts";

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
  const [entries, setEntries] = useState<ProjectMemoryEntry[] | null>(null);
  const [next, setNext] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async (before: string | null) => {
    setBusy(true);
    try {
      const page = await api.projectMemory(projectId, before ?? undefined);
      setEntries((current) => before === null ? page.items : [...current ?? [], ...page.items]);
      setNext(page.next);
      setError(null);
    } catch (failure) {
      setError(describe(failure));
    } finally {
      setBusy(false);
    }
  }, [api, projectId]);

  useEffect(() => { void load(null); }, [load]);

  return (
    <section className="flex flex-col gap-2">
      <h2 className="text-sm font-semibold">Project memory</h2>
      <p className="text-xs text-muted-foreground">Notes that agents keep for later sessions of this project. A lead reads them with memory_list.</p>
      {error && <p role="alert" className="text-xs text-danger">{error}</p>}
      {entries && <MemoryEntries entries={entries} />}
      {next && <div><Button size="sm" variant="outline" disabled={busy} onClick={() => void load(next)}>Show older entries</Button></div>}
    </section>
  );
}
