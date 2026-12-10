// A sandbox in the list of sandboxes, and the form for a new cloud sandbox. From a sandbox, open its chat session,
// the agent, or a shell. The control plane starts, stops, repairs, and deletes only its own cloud sandboxes; a
// sandbox on a computer gets a hint with the CLI command. The same rules as the old page (src/web/index.html).
import { useState } from "react";
import { Bot, Cloud, Container, MessageSquare, Play, Square, SquareTerminal, Trash2, Wrench } from "lucide-react";
import type { SandboxInfo, SandboxOverview } from "@orchestra/client-core/types.ts";
import { useSandUi } from "../context.tsx";
import { useNow } from "../lib/hooks.ts";
import { relTime } from "../lib/utils.ts";
import { Badge } from "./ui/badge.tsx";
import { Button } from "./ui/button.tsx";
import { Input, Label, Select } from "./ui/input.tsx";

export function SandboxCard({ sandbox: s, terminals, onChange }: { sandbox: SandboxInfo; terminals: boolean; onChange: () => Promise<void> }) {
  const { api, navigate } = useSandUi();
  const now = useNow();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const running = s.state === "running";
  const Icon = s.backend.kind === "azure" ? Cloud : Container;

  const act = async (label: string, run: () => Promise<void>) => {
    setBusy(label);
    setError(null);
    try {
      await run();
      await onChange();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };
  const terminal = (command: "agent" | "shell") => navigate({ to: "sandboxTerminal", id: s.id, command });

  return (
    <li className="rounded-md border border-border p-3" data-testid={`sandbox-${s.name}`}>
      <div className="flex items-start gap-2.5">
        <Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="truncate text-[13px] font-semibold">{s.name}</span>
            <Badge tone={running ? (s.reachable ? "ok" : "warn") : "outline"}>{running ? (s.reachable ? "Running" : "Running, no connection") : s.state.charAt(0).toUpperCase() + s.state.slice(1)}</Badge>
          </div>
          <div className="truncate text-[11px] text-muted-foreground">
            {s.backend.kind === "azure" ? "Azure" : "Docker"} · {s.location || s.backend.label} · changed {relTime(s.updatedAt, now)}
          </div>
        </div>
      </div>

      <div className="mt-2.5 flex flex-wrap gap-1.5">
        {s.chatSessionId && (
          <Button size="sm" variant="default" onClick={() => navigate({ to: "session", id: s.chatSessionId! })}><MessageSquare />Session</Button>
        )}
        {!s.chatSessionId && running && s.reachable && (
          <Button size="sm" onClick={() => navigate({ to: "new", sandbox: s.id })}><MessageSquare />New session</Button>
        )}
        {terminals && running && s.reachable && <>
          {s.hasAgent && !s.chatSessionId && <Button size="sm" onClick={() => terminal("agent")}><Bot />Agent session</Button>}
          <Button size="sm" onClick={() => terminal("shell")}><SquareTerminal />Shell</Button>
        </>}
        {s.owned && !running && <Button size="sm" disabled={!!busy} onClick={() => void act("start", () => api.startSandbox(s.id))}><Play />{busy === "start" ? "Starting…" : "Start"}</Button>}
        {s.owned && running && !s.reachable && <Button size="sm" disabled={!!busy} onClick={() => void act("repair", () => api.startSandbox(s.id))}><Wrench />{busy === "repair" ? "Repairing…" : "Repair"}</Button>}
        {s.owned && running && <Button size="sm" variant="ghost" disabled={!!busy} onClick={() => void act("stop", () => api.stopSandbox(s.id))}><Square />{busy === "stop" ? "Stopping…" : "Stop"}</Button>}
        {s.owned && (
          <Button size="sm" variant="ghost" className="text-danger" disabled={!!busy}
            onClick={() => { if (confirm(`Delete the sandbox "${s.name}"? Its files go away.`)) void act("delete", () => api.deleteSandbox(s.id)); }}>
            <Trash2 />{busy === "delete" ? "Deleting…" : "Delete"}
          </Button>
        )}
      </div>

      {!s.owned && (
        <p className="mt-2 text-[11px] text-muted-foreground">
          {running && !s.reachable
            ? <>No connection program. Run <code className="font-mono">sand agent {s.name}</code> on your computer.</>
            : !running ? <>Start it on your computer: <code className="font-mono">sand start {s.name}</code></> : null}
        </p>
      )}
      {error && <p role="alert" className="mt-2 text-[12px] text-danger">{error}</p>}
    </li>
  );
}

const HARNESSES: [string, string][] = [["omp", "omp"], ["claude", "Claude Code"], ["", "No agent"]];

export function NewSandbox({ cloud, onDone }: { cloud: NonNullable<SandboxOverview["cloud"]>; onDone: () => void }) {
  const { api, Link } = useSandUi();
  const [name, setName] = useState("");
  const [harness, setHarness] = useState("omp");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The same rule as the old page.
  const valid = /^[a-z][a-z0-9-]{0,39}$/.test(name);

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.createSandbox({ name, ...(harness ? { harness } : {}) });
      onDone();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };

  return (
    <form className="space-y-3 rounded-md border border-border p-3" onSubmit={(e) => { e.preventDefault(); if (valid && !busy) void submit(); }}>
      <div className="text-[13px] font-semibold">New cloud sandbox</div>
      <p className="text-[11px] text-muted-foreground">{cloud.backend} · {cloud.location} · <span className="font-mono">{cloud.image}</span></p>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1">
          <Label htmlFor="sbx-name">Name</Label>
          <Input id="sbx-name" value={name} autoCapitalize="none" autoComplete="off" spellCheck={false} autoFocus placeholder="for example dev" onChange={(e) => setName(e.target.value.toLowerCase())} />
        </div>
        <div className="space-y-1">
          <Label htmlFor="sbx-harness">Agent</Label>
          <Select id="sbx-harness" value={harness} onChange={(e) => setHarness(e.target.value)}>
            {HARNESSES.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
          </Select>
        </div>
      </div>
      {name && !valid && <p className="text-[11px] text-danger">Use lower-case letters, digits, and "-". Start with a letter.</p>}
      {busy && <p className="text-[11px] text-muted-foreground">The service makes and prepares the sandbox. This can take one minute.</p>}
      {error && <p role="alert" className="text-[12px] text-danger">{error}</p>}
      <div className="flex gap-2">
        <Button type="submit" variant="default" size="sm" disabled={!valid || busy}>{busy ? "Making…" : "Make the sandbox"}</Button>
        <Button size="sm" variant="ghost" disabled={busy} onClick={onDone}>Cancel</Button>
      </div>
      <p className="text-[11px] text-muted-foreground">A sandbox on your computer: run <code className="font-mono">sand new &lt;name&gt;</code>. <Link route={{ to: "settings" }} className="underline">Install the CLI</Link></p>
    </form>
  );
}
