import { useCallback, useEffect, useState, type FormEvent } from "react";
import { allows, type Lead, type LeadThread, type LeadTranscriptItem, type Me, type Project } from "@orchestra/orchestra-contract";
import { Badge } from "@orchestra/ui-session/components/ui/badge.tsx";
import { EmptyState, ErrorState, LoadingState } from "@orchestra/ui-session/components/app-state.tsx";
import { Button } from "@orchestra/ui-session/components/ui/button.tsx";
import { describe, type OrchestraApi } from "./api.ts";

export function ProjectLeadsTab({ api, project, me }: { api: OrchestraApi; project: Project; me: Me }) {
  const canContribute = allows(project.role, "write") && project.state === "active";
  const [ownerFilter, setOwnerFilter] = useState<"all" | "me">("all");
  const [threads, setThreads] = useState<LeadThread[] | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [lead, setLead] = useState<Lead | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [title, setTitle] = useState("");
  const [prompt, setPrompt] = useState("");

  const reload = useCallback(async () => {
    try {
      const [items, ownLead] = await Promise.all([
        api.leadThreads(project.id, ownerFilter),
        canContribute ? api.lead(project.id) : Promise.resolve(null),
      ]);
      setThreads(items);
      setLead(ownLead);
      setError(null);
      setSelectedId((current) => current && items.some((item) => item.id === current) ? current : items[0]?.id ?? null);
    } catch (failure) {
      setError(describe(failure));
    }
  }, [api, canContribute, ownerFilter, project.id]);

  useEffect(() => {
    void reload();
    const timer = setInterval(() => void reload(), 15_000);
    return () => clearInterval(timer);
  }, [reload]);

  const selected = threads?.find((thread) => thread.id === selectedId) ?? null;
  const mine = selected !== null && selected.ownerUserId === me.id && canContribute;

  const run = async (key: string, action: () => Promise<unknown>) => {
    setBusy(key);
    try {
      await action();
      setError(null);
      await reload();
    } catch (failure) {
      setError(describe(failure));
    } finally {
      setBusy(null);
    }
  };

  const createThread = async (event: FormEvent) => {
    event.preventDefault();
    if (!prompt.trim()) return;
    await run("create", async () => {
      const thread = await api.createLeadThread(project.id, {
        clientThreadId: crypto.randomUUID(),
        ...(title.trim() ? { title: title.trim() } : {}),
        prompt: prompt.trim(),
      });
      setTitle("");
      setPrompt("");
      setSelectedId(thread.id);
      setOwnerFilter("me");
    });
  };

  return (
    <section className="flex flex-col gap-4" aria-label="Project leads">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold">Project leads</h2>
          <p className="text-sm text-muted-foreground">Lead sessions use their owner's inference. Other members see sanitized, read-only transcripts.</p>
        </div>
        <Button variant="outline" size="sm" onClick={() => void reload()} disabled={busy !== null}>Refresh</Button>
      </div>

      {canContribute && lead && (
        <div className="rounded-md border p-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold">Your lead settings</h3>
              <p className="text-xs text-muted-foreground">Model: {lead.model ?? "Sand default"}</p>
            </div>
            <label className="flex min-h-10 items-center gap-2 text-sm">
              <input
                aria-label="Automatically start lead children"
                type="checkbox"
                checked={lead.autoStart}
                disabled={busy !== null}
                onChange={(event) => void run("settings", async () => {
                  const saved = await api.saveLeadSettings(project.id, {
                    autoStart: event.currentTarget.checked,
                    model: lead.model,
                    expectedVersion: lead.version,
                  });
                  setLead(saved);
                })}
              />
              Automatically start children
            </label>
          </div>
        </div>
      )}

      {canContribute && (
        <form className="flex flex-col gap-2 rounded-md border p-3" onSubmit={(event) => void createThread(event)}>
          <h3 className="text-sm font-semibold">Start a lead thread</h3>
          <input className="min-h-10 rounded-md border bg-background px-3 text-sm" value={title} onChange={(event) => setTitle(event.target.value)} placeholder="Thread title (optional)" aria-label="Thread title" />
          <textarea className="min-h-24 rounded-md border bg-background p-3 text-sm" value={prompt} onChange={(event) => setPrompt(event.target.value)} placeholder="Describe the goal for the lead" aria-label="Lead prompt" />
          <Button type="submit" className="min-h-10 w-fit" disabled={busy !== null || !prompt.trim()}>{busy === "create" ? "Starting…" : "Start lead"}</Button>
        </form>
      )}

      {error ? <ErrorState>{error}</ErrorState> : null}
      <div className="flex gap-2" role="group" aria-label="Filter lead threads">
        {(["all", "me"] as const).map((filter) => (
          <Button key={filter} variant={ownerFilter === filter ? "default" : "outline"} size="sm" aria-pressed={ownerFilter === filter} onClick={() => setOwnerFilter(filter)}>
            {filter === "all" ? "All" : "Mine"}
          </Button>
        ))}
      </div>

      {threads === null ? <LoadingState label="Loading lead threads…" /> : threads.length === 0 ? (
        <EmptyState className="text-left">No lead threads match this filter.</EmptyState>
      ) : (
        <div className="grid gap-4 lg:grid-cols-[minmax(14rem,0.7fr)_minmax(0,1.3fr)]">
          <ul className="divide-y rounded-md border" aria-label="Lead threads">
            {threads.map((thread) => (
              <li key={thread.id}>
                <button className={`flex min-h-14 w-full flex-col items-start gap-1 px-3 py-2 text-left hover:bg-accent ${selectedId === thread.id ? "bg-accent" : ""}`} onClick={() => setSelectedId(thread.id)}>
                  <span className="flex w-full items-center justify-between gap-2 text-sm font-medium">
                    <span className="truncate">{thread.title}</span>
                    <Badge tone={thread.state === "open" ? "ok" : "neutral"}>{thread.state}</Badge>
                  </span>
                  <span className="text-xs text-muted-foreground">{thread.ownerName}{thread.ownerUserId === me.id ? " (Mine)" : ""} · {thread.children.length} children</span>
                </button>
              </li>
            ))}
          </ul>
          {selected && (
            <LeadThreadView
              api={api}
              project={project}
              thread={selected}
              me={me}
              mine={mine}
              busy={busy}
              run={run}
            />
          )}
        </div>
      )}
    </section>
  );
}

function LeadThreadView({
  api, project, thread, me, mine, busy, run,
}: {
  api: OrchestraApi;
  project: Project;
  thread: LeadThread;
  me: Me;
  mine: boolean;
  busy: string | null;
  run: (key: string, action: () => Promise<unknown>) => Promise<void>;
}) {
  const liveHref = (sessionId: string) => `#/projects/${encodeURIComponent(project.id)}/sessions/${encodeURIComponent(sessionId)}`;
  const loadThreadTranscript = useCallback((after: number) => api.leadTranscript(thread.id, after), [api, thread.id]);
  return (
    <article className="flex min-w-0 flex-col gap-4 rounded-md border p-3" aria-label={`Lead thread ${thread.title}`}>
      <header className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="text-base font-semibold">{thread.title}</h3>
          <p className="text-xs text-muted-foreground">Owner: {thread.ownerName}</p>
        </div>
        {mine && thread.state !== "archived" && (
          <Button variant="danger" size="sm" disabled={busy !== null} onClick={() => void run("archive", () => api.archiveLeadThread(thread.id))}>
            {busy === "archive" ? "Archiving…" : "Archive thread"}
          </Button>
        )}
      </header>

      {mine && thread.sessionId && thread.state !== "archived" ? (
        <a className="flex min-h-10 w-fit items-center rounded-md bg-primary px-3 text-sm font-medium text-primary-foreground" href={liveHref(thread.sessionId)}>
          Open live lead chat
        </a>
      ) : (
        <>
          <p className="rounded-md bg-muted p-3 text-sm">Read-only: this lead uses {thread.ownerName}&apos;s inference.</p>
          <ReadOnlyTranscript key={`thread-${thread.id}`} load={loadThreadTranscript} />
        </>
      )}

      <section className="flex flex-col gap-2">
        <h4 className="text-sm font-semibold">Delegations</h4>
        {thread.children.length === 0 ? <p className="text-sm text-muted-foreground">No child sessions.</p> : (
          <ul className="flex flex-col gap-3">
            {thread.children.map((child) => (
              <li key={child.id} className="rounded-md border p-3">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <p className="text-sm font-medium">{child.title}</p>
                    <p className="text-xs text-muted-foreground">{child.state}{child.resultState ? ` · ${child.resultState}` : ""}</p>
                  </div>
                  {mine && child.state === "proposed" && (
                    <div className="flex gap-2">
                      <Button size="sm" disabled={busy !== null} onClick={() => void run(`approve-${child.id}`, () => api.approveLeadDelegation(child.id))}>Approve</Button>
                      <Button variant="outline" size="sm" disabled={busy !== null} onClick={() => void run(`reject-${child.id}`, () => api.rejectLeadDelegation(child.id))}>Reject</Button>
                    </div>
                  )}
                  {mine && child.state === "running" && (
                    <Button variant="danger" size="sm" disabled={busy !== null} onClick={() => void run(`stop-${child.id}`, () => api.stopLeadDelegation(child.id))}>Stop</Button>
                  )}
                </div>
                {child.resultSummary && <p className="mt-2 whitespace-pre-wrap break-words text-sm">{child.resultSummary}</p>}
                {mine && child.childSessionId ? (
                  <a className="mt-2 inline-flex min-h-9 items-center text-sm underline" href={liveHref(child.childSessionId)}>Open live child chat</a>
                ) : child.childSessionId ? (
                  <div className="mt-3">
                    <p className="mb-2 text-xs text-muted-foreground">Read-only: this lead uses {thread.ownerName}&apos;s inference.</p>
                    <ReadOnlyTranscript key={`child-${child.id}`} load={(after) => api.delegationTranscript(child.id, after)} />
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </section>
    </article>
  );
}

function ReadOnlyTranscript({ load }: { load: (after: number) => Promise<{ items: LeadTranscriptItem[]; nextAfter: number; hasMore: boolean }> }) {
  const [items, setItems] = useState<LeadTranscriptItem[]>([]);
  const [after, setAfter] = useState(0);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    const poll = async () => {
      try {
        const page = await load(after);
        if (!live) return;
        setItems((current) => {
          const seen = new Set(current.map((item) => item.seq));
          return [...current, ...page.items.filter((item) => !seen.has(item.seq))];
        });
        if (page.nextAfter > after) setAfter(page.nextAfter);
        setError(null);
      } catch (failure) {
        if (live) setError(describe(failure));
      }
    };
    void poll();
    const timer = setInterval(() => void poll(), 5_000);
    return () => { live = false; clearInterval(timer); };
  }, [after, load]);

  return (
    <div className="flex flex-col gap-2" aria-label="Read-only transcript" aria-live="polite">
      {error ? <ErrorState>{error}</ErrorState> : null}
      {items.length === 0 && !error ? <p className="text-sm text-muted-foreground">No transcript items yet.</p> : (
        <ol className="flex max-h-96 flex-col gap-2 overflow-auto">
          {items.map((item) => (
            <li key={item.seq} className="rounded-md bg-muted p-2 text-sm">
              {item.kind === "tool"
                ? <><Badge tone="outline">{item.toolName}</Badge><span className="ml-2 text-muted-foreground">{item.summary}</span></>
                : <><span className="mb-1 block text-xs font-medium text-muted-foreground">{item.kind === "user" ? "User" : "Assistant"}</span><p className="whitespace-pre-wrap break-words">{item.text}</p></>}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
