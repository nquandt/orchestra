// Open requests, pinned above the transcript: an approval, a question, a choice, a plan.
import { useState } from "react";
import { MessageCircleQuestion, ShieldAlert } from "lucide-react";
import type { AgentRequest, RequestDecision } from "@orchestra/client-core/types.ts";
import { cn } from "../lib/utils.ts";
import { Button } from "./ui/button.tsx";
import { Input } from "./ui/input.tsx";

export function RequestCard({ req, onAnswer, onShow, presentation }: { req: AgentRequest; onAnswer: (d: RequestDecision) => void; onShow?: () => void; presentation?: "lead" }) {
  if (req.kind === "question" || req.kind === "choice") return <QuestionCard req={req} onAnswer={onAnswer} onShow={onShow} presentation={presentation} />;
  return <PermissionCard req={req} onAnswer={onAnswer} onShow={onShow} />;
}

function PermissionCard({ req, onAnswer, onShow }: { req: AgentRequest; onAnswer: (d: RequestDecision) => void; onShow?: () => void }) {
  const [denying, setDenying] = useState(false);
  const [msg, setMsg] = useState("");
  return (
    <div className="rounded-lg border border-warn/50 bg-warn-bg/60 p-2.5" role="region" aria-label="Approval request">
      <div className="flex items-center gap-2 text-[13px] font-semibold">
        <ShieldAlert className="size-4 text-warn" />
        <span className="min-w-0 flex-1 truncate">{req.kind === "plan" ? "Approve the plan" : req.title}</span>
        {onShow && <button onClick={onShow} className="text-[11px] font-normal text-muted-foreground underline">Show in transcript</button>}
      </div>
      {req.preview && <pre className="mt-1.5 overflow-x-auto rounded border border-border bg-card px-2 py-1 font-mono text-xs whitespace-pre-wrap">{req.preview}</pre>}
      {!denying ? (
        <div className="mt-2 flex flex-wrap gap-1.5">
          <Button size="sm" variant="default" onClick={() => onAnswer({ type: "allow_once" })}>Allow</Button>
          <Button size="sm" onClick={() => onAnswer({ type: "allow_session" })}>Allow for this session</Button>
          <Button size="sm" variant="ghost" className="text-danger" onClick={() => setDenying(true)}>Deny…</Button>
        </div>
      ) : (
        <form className="mt-2 flex gap-1.5" onSubmit={(e) => { e.preventDefault(); onAnswer({ type: "deny", ...(msg ? { message: msg } : {}) }); }}>
          <Input autoFocus value={msg} onChange={(e) => setMsg(e.target.value)} placeholder="Tell the agent why (optional)" className="h-7 bg-card text-xs" />
          <Button size="sm" variant="danger" type="submit">Deny</Button>
          <Button size="sm" variant="ghost" onClick={() => setDenying(false)}>Cancel</Button>
        </form>
      )}
    </div>
  );
}

function QuestionCard({ req, onAnswer, onShow, presentation }: { req: AgentRequest; onAnswer: (d: RequestDecision) => void; onShow?: () => void; presentation?: "lead" }) {
  const lead = presentation === "lead";
  const qs = req.questions ?? [{ id: "q", text: req.title, options: req.options ?? [], multiSelect: false }];
  const [values, setValues] = useState<string[][]>(qs.map(() => []));
  const [other, setOther] = useState<string[]>(qs.map(() => ""));
  const pick = (qi: number, opt: string, multi: boolean) => setValues((v) => v.map((cur, i) => i !== qi ? cur : multi ? (cur.includes(opt) ? cur.filter((x) => x !== opt) : [...cur, opt]) : [opt]));
  const final = values.map((v, i) => (other[i] ? [...v, other[i]!] : v));
  const ready = final.every((v) => v.length > 0);
  return (
    <div className={cn(lead ? "rounded-md bg-warn-bg p-3" : "rounded-lg border border-violet/40 bg-violet-bg/60 p-2.5")} role="region" aria-label="Question">
      <div className={cn("flex items-center gap-2", lead ? "mb-1 text-xs font-medium text-warn" : "text-[13px] font-semibold")}>
        {lead ? <span aria-hidden="true" className="size-2 shrink-0 rounded-full bg-warn" /> : <MessageCircleQuestion className="size-4 text-violet" />}
        <span className="min-w-0 flex-1 truncate">{lead ? "The lead asks you" : req.title}</span>
        {onShow && <button onClick={onShow} className="text-[11px] font-normal text-muted-foreground underline">Show in transcript</button>}
      </div>
      <div className={cn(lead ? "space-y-2" : "mt-2 space-y-2.5")}>
        {qs.map((q, qi) => (
          <fieldset key={q.id}>
            <legend className="mb-1 text-[13px]">
              {q.header && <span className={cn("mr-1.5 rounded px-1 py-px text-[10px] font-semibold tracking-wide uppercase", lead ? "bg-background text-muted-foreground" : "bg-card text-muted-foreground")}>{q.header}</span>}
              {q.text} {q.multiSelect && <span className="text-[11px] text-muted-foreground">(one or more)</span>}
            </legend>
            <div className="flex flex-col gap-1">
              {q.options.map((o) => {
                const on = values[qi]!.includes(o);
                return (
                  <button key={o} type="button" role={q.multiSelect ? "checkbox" : "radio"} aria-checked={on} onClick={() => pick(qi, o, q.multiSelect)}
                    className={cn("flex items-center gap-2 rounded-md border px-2 py-1.5 text-left text-[13px]", lead ? "bg-background" : "bg-card", on ? "border-violet ring-1 ring-violet" : "border-border hover:bg-accent")}>
                    <span className={cn("flex size-3.5 shrink-0 items-center justify-center border border-muted-foreground/60", q.multiSelect ? "rounded-sm" : "rounded-full", on && "border-violet bg-violet")} />
                    {o}
                  </button>
                );
              })}
              {(req.allowOther || req.kind === "question") && (
                <Input value={other[qi]} onChange={(e) => setOther((v) => v.map((x, i) => (i === qi ? e.target.value : x)))} placeholder="Your answer" className="h-7 bg-background text-xs" />
              )}
            </div>
          </fieldset>
        ))}
      </div>
      <div className={cn("flex gap-1.5", lead ? "mt-3" : "mt-2.5")}>
        <Button size="sm" variant="default" disabled={!ready} onClick={() => onAnswer({ type: "answer", values: final })}>Answer</Button>
        <Button size="sm" variant={lead ? "outline" : "ghost"} className={lead ? "bg-background" : undefined}
          onClick={() => onAnswer({ type: "deny", message: "The owner skipped the question." })}>{lead ? "Not now" : "Skip"}</Button>
      </div>
    </div>
  );
}
