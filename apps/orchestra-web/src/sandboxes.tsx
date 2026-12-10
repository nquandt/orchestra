import { useCallback, useEffect, useState } from "react";
import { ArrowLeft } from "lucide-react";
import type { SessionSummary } from "@orchestra/client-core/types.ts";
import { EmptyState, ErrorState, LoadingState } from "@orchestra/ui-session/components/app-state.tsx";
import { Button } from "@orchestra/ui-session/components/ui/button.tsx";
import { PageHeader } from "@orchestra/ui-session/components/settings-page.tsx";
import { StatusBadge } from "@orchestra/ui-session/components/status.tsx";
import { relTime } from "@orchestra/ui-session/lib/utils.ts";
import { describe, type OrchestraApi } from "./api.ts";
import { useLoad } from "./pages.tsx";

export function SandboxesPage({ api }: { api: OrchestraApi }) {
  const [sandReady, setSandReady] = useState<boolean | null>(null);
  const [sandError, setSandError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    void api.sandAvailable().then((ready) => { if (live) setSandReady(ready); }, (failure) => {
      if (live) { setSandError(describe(failure)); setSandReady(false); }
    });
    return () => { live = false; };
  }, [api]);

  const loadSessions = useCallback(() => api.plainSessions(), [api]);
  const { value: sessions, error: sessionsError, reload, setValue } = useLoad(loadSessions, sandReady === true);
  const loadModels = useCallback(() => api.sandModels("omp"), [api]);
  const { value: modelList, error: modelError } = useLoad(loadModels, sandReady === true);
  const loadBackend = useCallback(() => api.sandBackend(), [api]);
  const { value: backend, error: backendError } = useLoad(loadBackend, sandReady === true);
  useEffect(() => {
    if (sandReady !== true) return;
    const unsubscribe = api.subscribeSandSessions(reload);
    window.addEventListener("focus", reload);
    return () => {
      unsubscribe();
      window.removeEventListener("focus", reload);
    };
  }, [api, sandReady, reload]);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [createdId, setCreatedId] = useState<string | null>(null);
  const canCreate = sandReady === true && !!backend && !!modelList?.default && !busy;

  const create = async () => {
    if (!backend || !modelList?.default || busy) return;
    setBusy(true);
    setProblem(null);
    setCreatedId(null);
    try {
      const id = await api.createPlainSession(backend, modelList.default);
      setValue(await api.plainSessions());
      setCreatedId(id);
    } catch (failure) {
      setProblem(describe(failure));
      reload();
    } finally {
      setBusy(false);
    }
  };

  const back = <a href="#/" aria-label="Back to sessions" className="flex size-10 items-center justify-center rounded-md hover:bg-accent"><ArrowLeft className="size-5" /></a>;
  return (
    <div className="flex flex-col gap-4">
      <PageHeader title="Sandboxes" sub="Plain Sand sessions, not attached to an Orchestra project." back={back}
        actions={<Button variant="default" disabled={!canCreate} onClick={() => void create()}>{busy ? "Creating…" : "New sandbox"}</Button>} />
      {sandReady === null && <LoadingState label="Checking Sand sign-in…" />}
      {sandReady === false && (
        <section className="flex flex-col items-start gap-2">
          <p className="text-sm text-muted-foreground">Sign in to Sand to list and create plain sessions.</p>
          {sandError && <ErrorState>{sandError}</ErrorState>}
          <Button onClick={async () => {
            try { await api.connectSand(); setSandReady(await api.sandAvailable()); setSandError(null); }
            catch (failure) { setSandError(describe(failure)); }
          }}>Sign in to Sand</Button>
        </section>
      )}
      {sandReady === true && (
        <>
          {(sessionsError || modelError || backendError || problem) && <ErrorState>{problem ?? sessionsError ?? modelError ?? backendError}</ErrorState>}
          {!backend && !backendError && <EmptyState className="text-left">Sand has no cloud backend configured for a new sandbox.</EmptyState>}
          {modelList && modelList.models.length === 0 && <EmptyState className="text-left">No model is available. Sign in to a model provider in Sand, then reload.</EmptyState>}
          {createdId && <p className="text-xs text-muted-foreground">Created plain session {createdId}.</p>}
          {!sessions && !sessionsError && <LoadingState label="Loading plain sessions…" />}
          {sessions?.length === 0 && <EmptyState className="text-left">No plain Sand sessions yet. New sandbox creates an empty-folder session with no project label.</EmptyState>}
          {!!sessions?.length && (
            <ul className="divide-y rounded-md border">
              {sessions.map((session: SessionSummary) => {
                const href = api.sandLink(session.id);
                return <li key={session.id} className="flex items-center gap-3 px-3 py-3">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium">{session.title || "New sandbox"}</p>
                    <p className="text-xs text-muted-foreground">{session.sandboxId ? `Sandbox ${session.sandboxId}` : `Session ${session.id}`} · updated {relTime(session.updatedAt)}</p>
                  </div>
                  <StatusBadge status={session.status} attention={session.attention} />
                  {href && <a className="text-xs underline" href={href}>Open in Sand</a>}
                </li>;
              })}
            </ul>
          )}
        </>
      )}
    </div>
  );
}
