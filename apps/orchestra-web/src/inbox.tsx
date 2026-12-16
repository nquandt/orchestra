// The Inbox page: what needs the person, across their projects. Its own chunk (React.lazy).
import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { NeedsYouCard, Project } from "@orchestra/orchestra-contract";
import { Badge } from "@orchestra/ui-session/components/ui/badge.tsx";
import { LoadingState } from "@orchestra/ui-session/components/app-state.tsx";
import { Button } from "@orchestra/ui-session/components/ui/button.tsx";
import { PageHeader } from "@orchestra/ui-session/components/settings-page.tsx";
import { relTime } from "@orchestra/ui-session/lib/utils.ts";
import { describe, type OrchestraApi } from "./api.ts";
import { go } from "./route.ts";
import { NEEDS_YOU_DISMISSED_PREFIX, needsYouCardKey, needsYouItemIsTerminal, needsYouItemKey, orderNeedsYouCards, parseDismissedNeedsYou } from "./needs-you-model.ts";
import { heldReasonText, requestKindText } from "./requests.tsx";
import { PullRequestList, SubmissionLinks } from "./submission.tsx";
import { Problem } from "./pending.tsx";
import { needsYouQuery, useNeedsYouItemStates, useSubmitHeld } from "./queries.ts";

/**
 * The Inbox (`#/inbox`): the cards of `GET /v1/needs-you` that the person has not dismissed and whose item is open. The
 * sidebar badge counts the same cards (`countNeedsYouCards`).
 */
export function InboxPage({ api, projects, projectsError, personId }: { api: OrchestraApi; projects: Project[] | null; projectsError: string | null; personId: string }) {
  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 p-4 sm:px-6">
      <PageHeader title="Inbox" />
      <Problem message={projectsError} />
      <NeedsYouList api={api} projects={projects} personId={personId} />
    </div>
  );
}

function readDismissedNeedsYou(personId: string): Set<string> {
  try { return parseDismissedNeedsYou(window.localStorage.getItem(`${NEEDS_YOU_DISMISSED_PREFIX}${personId}`)); }
  catch { return new Set(); }
}

export function NeedsYouList({ api, projects, personId }: { api: OrchestraApi; projects: Project[] | null; personId: string }) {
  const needsYou = useQuery(needsYouQuery(api));
  const cards = needsYou.data;
  const error = needsYou.error && !cards ? describe(needsYou.error) : null;
  const submitHeldDispatch = useSubmitHeld(api);
  const submitting = submitHeldDispatch.isPending;
  const [actionError, setActionError] = useState<string | null>(null);
  const [dismissed, setDismissed] = useState(() => readDismissedNeedsYou(personId));
  // The state of each card's item, from the boards of their projects (the cache that the boards read too).
  const itemStates = useNeedsYouItemStates(api, cards);

  useEffect(() => { setDismissed(readDismissedNeedsYou(personId)); }, [personId]);
  const submitHeld = async (card: Extract<NeedsYouCard, { kind: "dispatch_held" }>) => {
    setActionError(null);
    try {
      // The card goes when the server took the work: the mutation reads Needs you again.
      await submitHeldDispatch.mutateAsync(card);
    } catch (e) {
      setActionError(describe(e));
    }
  };
  const dismiss = (card: NeedsYouCard) => {
    const next = new Set(dismissed);
    next.add(needsYouCardKey(card));
    setDismissed(next);
    try { window.localStorage.setItem(`${NEEDS_YOU_DISMISSED_PREFIX}${personId}`, JSON.stringify([...next])); } catch { /* Storage can be disabled. */ }
  };
  const visibleCards = orderNeedsYouCards((cards ?? []).filter((card) => {
    const state = itemStates.get(needsYouItemKey(card));
    return state !== undefined && state !== "checking" && state !== "unknown"
      ? !needsYouItemIsTerminal(state) && !dismissed.has(needsYouCardKey(card))
      : state === "unknown" && !dismissed.has(needsYouCardKey(card));
  }));
  const checking = cards?.some((card) => {
    const state = itemStates.get(needsYouItemKey(card));
    return state === undefined || state === "checking";
  }) ?? false;

  return (
    <section className="flex flex-col gap-2">
      <Problem message={error} />
      {cards && visibleCards.length === 0 && (checking
        ? <LoadingState label="Checking item status…" />
        : <p className="text-xs text-muted-foreground">Nothing needs your attention.</p>)}
      <ul className="divide-y rounded-md border">
        {visibleCards.map((card) => {
          const label = card.kind === "sand_grant" ? "Grant needed"
            : card.kind === "dispatch_held" ? (card.reason === "deadline" ? "Time limit reached" : card.reason === "turn_limit" ? "Turn limit reached" : "Session needs attention")
              : card.kind === "dispatch_question" || card.kind === "lead_question" ? "Waiting for your answer"
                : card.kind === "timed_out" ? (card.reason === "pickup" ? "Ready item timed out" : "Review overdue")
                  : "Return limit reached";
          const projectName = projects?.find((project) => project.id === card.projectId)?.name ?? "Project";
          const question = card.kind === "dispatch_question" || card.kind === "lead_question" ? card : null;
          const sandLink = question ? api.sandLink(question.sessionId) : null;
          const hint = card.kind === "dispatch_held" ? heldReasonText(card.reason) : null;
          return <li key={needsYouCardKey(card)}>
            <div className="flex items-start gap-1">
              <button type="button" className="flex min-h-14 min-w-0 flex-1 items-center gap-3 px-3 py-2 text-left hover:bg-accent" onClick={() => card.kind === "lead_question" ? go({ page: "thread", projectId: card.projectId, threadId: card.threadId }) : go({ page: "item", projectId: card.projectId, itemId: card.itemId })}>
                <span className="min-w-0 flex-1">
                  <span className="flex min-w-0 items-center gap-2"><Badge tone="warn" className="shrink-0">{label}</Badge><span className="truncate font-medium">{card.title}</span></span>
                  <span className="block truncate text-xs text-muted-foreground">{projectName}</span>
                </span>
                <span className="shrink-0 text-xs text-muted-foreground">{relTime(Date.parse(card.since))}</span>
              </button>
              <Button type="button" size="sm" variant="ghost" className="m-1 min-h-9 shrink-0" aria-label={`Dismiss ${card.title}`} onClick={() => dismiss(card)}>Dismiss</Button>
            </div>
            {card.kind === "sand_grant" && <p className="px-3 pb-2 text-xs text-muted-foreground">Grant Orchestra in Sand under Settings → Services, then resume the session.</p>}
            {hint && <p className="px-3 pb-2 text-xs text-muted-foreground">{hint}</p>}
            {card.kind === "dispatch_held" && card.canSubmitForReview && <div className="flex flex-col items-start gap-2 px-3 pb-3 text-xs">
              <PullRequestList pullRequests={card.pullRequests} />
              <Button type="button" size="sm" disabled={submitting} onClick={() => void submitHeld(card)}>Submit for review</Button>
              <Problem message={actionError} />
            </div>}
            {question && <p className="px-3 pb-2 text-xs text-muted-foreground">
              The {question.kind === "lead_question" ? (question.delegationId ? "child session" : "lead") : "agent"} asks {requestKindText(question.requestKind)}.{" "}
              {sandLink ? <a className="underline underline-offset-2" href={sandLink} target="_blank" rel="noreferrer">Answer in Sand</a> : "Answer it in Sand."}
            </p>}
            {card.kind === "timed_out" && card.submission && <div className="px-3 pb-2">
              <SubmissionLinks submission={card.submission} sandLink={api.sandLink(card.submission.ref)} compact />
            </div>}
          </li>;
        })}
      </ul>
    </section>
  );
}
