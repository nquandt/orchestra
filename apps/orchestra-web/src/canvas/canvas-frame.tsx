// The sandboxed frame of one canvas, and its bridge (bridge-host.ts). See protocol.ts for the sandbox and the CSP.
import { useEffect, useMemo, useRef, useState } from "react";
import { QueryObserver, useQueryClient } from "@tanstack/react-query";
import type { CanvasDocument, CanvasQueryName, Me, Project } from "@orchestra/orchestra-contract";
import { Button } from "@orchestra/ui-session/components/ui/button.tsx";
import runtime from "virtual:canvas-frame";
import type { OrchestraApi } from "../api.ts";
import { describe } from "../api.ts";
import { acceptsEvent, CanvasBridgeHost, type NavigateTarget } from "./bridge-host.ts";
import { canvasQuerySource } from "./data.ts";
import { CANVAS_SANDBOX, frameSrcdoc } from "./protocol.ts";
import { routeOfTarget } from "./navigate.ts";
import { go } from "../route.ts";

/** The dialogs of the page that a canvas can open; each resolves when the person confirms or closes it. */
export interface CanvasDialogs {
  askLead(prompt: string): Promise<{ started: boolean }>;
  createWorkItem(fields: { title?: string; description?: string }): Promise<{ created: boolean }>;
}

export function CanvasFrame({ api, project, me, document, stateKey, dialogs, onError, label }: {
  api: OrchestraApi;
  project: Project;
  me: Me | null;
  document: CanvasDocument;
  /**
   * Where `state.save` keeps values: a stored canvas id, or `builtin`. Null: a preview, whose state lives only in the
   * frame's page.
   */
  stateKey: string | null;
  dialogs: CanvasDialogs;
  onError?: (message: string) => void;
  label: string;
}) {
  const client = useQueryClient();
  const frame = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(320);
  const [stopped, setStopped] = useState<string | null>(null);
  const [run, setRun] = useState(0);
  const [saved, setSaved] = useState<Record<string, unknown> | null>(stateKey ? null : {});
  const dark = typeof window !== "undefined" && window.document.documentElement.classList.contains("dark");
  const srcdoc = useMemo(() => frameSrcdoc(runtime, document, { dark }), [document, dark]);
  const latest = useRef({ dialogs, onError, me });
  latest.current = { dialogs, onError, me };

  // The saved state of the canvas (the person's own values), before the first run.
  useEffect(() => {
    if (!stateKey) return;
    let live = true;
    api.canvasState(project.id, stateKey).then(
      (state) => live && setSaved(state.values),
      () => live && setSaved({}),
    );
    return () => { live = false; };
  }, [api, project.id, stateKey]);

  useEffect(() => {
    if (saved === null) return;
    setStopped(null);
    const memory: Record<string, unknown> = { ...saved };
    const bridge: CanvasBridgeHost = new CanvasBridgeHost(
      document.needs,
      (message) => frame.current?.contentWindow?.postMessage(message, "*"),
      {
        query: (name: CanvasQueryName, params, push) => {
          const source = canvasQuerySource(name, params, { api, projectId: project.id, meId: latest.current.me?.id ?? null, now: Date.now });
          const observer = new QueryObserver(client, source.options);
          const send = (result: ReturnType<typeof observer.getCurrentResult>) => {
            if (result.data !== undefined) push({ ok: true, data: source.view(result.data) });
            else if (result.error) push({ ok: false, error: describe(result.error) });
          };
          send(observer.getCurrentResult());
          return observer.subscribe(send);
        },
        askLead: (prompt) => latest.current.dialogs.askLead(prompt),
        createWorkItem: (fields) => latest.current.dialogs.createWorkItem(fields),
        navigate: async (target: NavigateTarget) => {
          go(routeOfTarget(target, project.id));
          return null;
        },
        saveState: async (key, value) => {
          memory[key] = value;
          if (stateKey) await api.saveCanvasState(project.id, stateKey, key, value);
          return null;
        },
        ready: () => bridge.init({
          state: memory, theme: { dark }, now: Date.now(),
          me: latest.current.me ? { id: latest.current.me.id, login: latest.current.me.login } : null,
          project: { id: project.id, name: project.name },
        }),
        height: (px) => setHeight(Math.max(80, px)),
        error: (message) => latest.current.onError?.(message),
        stopped: (reason) => setStopped(reason),
      },
      Date.now,
    );
    const listen = (event: MessageEvent) => {
      if (acceptsEvent(event, frame.current?.contentWindow)) bridge.receive(event.data);
    };
    window.addEventListener("message", listen);
    const watchdog = window.setInterval(() => bridge.tick(window.document.visibilityState === "visible"), 1000);
    return () => {
      window.removeEventListener("message", listen);
      window.clearInterval(watchdog);
      bridge.dispose();
    };
  }, [api, client, project.id, project.name, document.needs, stateKey, saved, dark, srcdoc, run]);

  if (stopped) {
    return (
      <div role="alert" className="flex flex-col items-start gap-2 rounded-[10px] border border-border bg-card p-4 text-sm">
        <div className="font-medium">This canvas stopped</div>
        <div className="text-muted-foreground">It was stopped because {stopped}.</div>
        <Button size="sm" onClick={() => setRun((n) => n + 1)}>Run again</Button>
      </div>
    );
  }
  if (saved === null) return <div className="h-40" aria-busy="true" />;
  return (
    <iframe
      key={`${run}`}
      ref={frame}
      title={label}
      sandbox={CANVAS_SANDBOX}
      srcDoc={srcdoc}
      referrerPolicy="no-referrer"
      allow=""
      className="block w-full rounded-[10px] border-0 bg-transparent"
      style={{ height }}
    />
  );
}
