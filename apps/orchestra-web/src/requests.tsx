import type { OpenSandRequest } from "@orchestra/orchestra-contract";
import type { OrchestraApi } from "./api.ts";

/** The words for the kind of an agent request (Sand: permission, question, choice, plan). */
export function requestKindText(kind: string): string {
  if (kind === "permission") return "a permission";
  if (kind === "choice") return "a choice";
  if (kind === "plan") return "a plan to approve";
  return "a question";
}

/** The text of a held dispatch result that needs a next step, or null when the result alone is enough. */
export function heldReasonText(result: string | null): string | null {
  if (result === "deadline") return "The session reached its time limit in Sand and ended. The work is not complete. Make the task smaller, or split it, then resume the session.";
  if (result === "turn_limit") return "The session reached its turn limit in Sand and ended. The work is not complete. Make the task smaller, or split it, then resume the session.";
  if (result === "no_grant") return "Grant Orchestra in Sand under Settings → Services, then resume the session.";
  return null;
}

/**
 * "Waiting for your answer": the agent of a session asks the person in Sand. Orchestra knows only the kind of the request,
 * not the text: the person reads and answers it in Sand. `who`: the person who can answer (the owner of the session).
 */
export function WaitingForAnswer({ api, sessionId, requests, who }: {
  api: OrchestraApi;
  sessionId: string;
  requests: OpenSandRequest[];
  who: string;
}) {
  if (requests.length === 0) return null;
  const first = requests[0]!;
  const link = api.sandLink(sessionId);
  const more = requests.length > 1 ? ` (${requests.length} open requests)` : "";
  const state = first.parked ? " The session is parked: the answer starts it again." : "";
  return (
    <div role="status" className="flex flex-col gap-1 rounded-md border border-amber-500/40 bg-amber-500/10 p-2 text-xs">
      <p className="font-medium">Waiting for your answer</p>
      <p>The agent asks {requestKindText(first.kind)}{more}. {who} answers it in Sand.{state}</p>
      {link
        ? <a className="inline-flex min-h-10 w-fit items-center underline underline-offset-2" href={link} target="_blank" rel="noreferrer">Answer in Sand</a>
        : <p className="text-muted-foreground">Open session <code>{sessionId}</code> in Sand to answer.</p>}
    </div>
  );
}
