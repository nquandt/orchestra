# Prompt for the next agent — web portal redesign

Copy everything below the line into a fresh session at `C:\repos\orchestra`.

---

You are picking up Orchestra, a cloud-hosted agentic software factory, at C:\repos\orchestra.
Your job is a **visual and structural redesign of the web portal** (`src/Orchestra.Web`).
It is **not** an API change.

Read these in order before changing anything:
  1. HANDOFF.md — the front door: current state, the deploy situation
  2. handoffs/HANDOFF-web-redesign.md — your brief. §3 "Things that will bite you" is the
     highest-value section in this repo for your task; do not skim it
  3. spec/openspecs/web-redesign.md — the spec of record, including seven open questions
     (WQ-01…07). It supersedes spec/archive/web-ui-revamp.md, whose direction it carries forward
  4. spec/ui-navigation.md — the current route table, which you are allowed to change and
     therefore obliged to update
  5. ADR-14 and ADR-18 in spec/decisions.md — the generated API contract, and the 404/403 seam
     your UI has to express faithfully

**See it before you change it.** This is not optional and it is not slow:

    ./dev.sh                              # ~10 min first time, seconds after
    bash scripts/verify-local-stack.sh    # expect 45 passed, 0 failed, 2 skipped

You need `jq` on PATH (`winget install jqlang.jq`, then restart the shell). Then work through
TESTING-LOCALLY.md §4 with two browser profiles — sign in as Local Owner in one and Local Member
in a private window. That walkthrough is what you are redesigning, and it is your acceptance test.

Confirm the tree is green before touching anything, so any later failure is yours:
`dotnet build Orchestra.slnx` and `dotnet test tests/Orchestra.Shared.Tests` (expect 226/226);
`bash scripts/typecheck-ts.sh`; and in src/Orchestra.Web, `bun run typecheck` and `bun run bundle`.
Three pre-existing TS failures in src/Orchestra.Agent/src/tools/git-commit.test.ts are **not yours**
— two are the repo's GPG hang, one is a real multi-line-commit-body bug confirmed at an earlier
commit.

## What to build

The owner's framing, verbatim: *"we need to overhaul navigation and some of the ai features…
I'm mostly looking for a visual improvement more than a functional one."* Scope your judgement
calls to that.

  - A **design system** — tokens and primitives, one place to change the look. Today every
    component re-types the same six hex values inline across ~15 files, and there is no dialog
    component at all, which is why destructive actions use `window.confirm()` and errors use
    `alert()`.
  - **Navigation that exists on every route.** It is currently hidden on detail pages by a regex,
    so the session view — where users spend most of their time — has no nav and no breadcrumb.
  - **The agent transcript as a first-class chat surface**, via assistant-ui over
    `useExternalStoreRuntime` (Orchestra already owns transcript state in `RemoteSession`).
  - **TanStack Query** for polled server state; **TanStack Router** migrated off its deprecated
    class API (it is already a dependency).
  - Proposed stack: Tailwind v4 + Radix Primitives wrapped shadcn-style. The reason is
    compatibility, not taste — assistant-ui and shadcn both ship Tailwind components.

Settle WQ-01/02 (styling stack) and WQ-03 (where worker logs go) **early and tell me your
reasoning**, because both shape everything after them.

## Constraints

  - Commit with `--no-gpg-sign` (GPG hangs in this repo). Commit as you go.
  - **DO NOT PUSH.** 27 commits are unpushed deliberately; pushing to main auto-deploys and
    deploying requires dropping the cloud database first (HANDOFF.md §4). That is the owner's
    decision, not yours.
  - **Do not weaken an access-control affordance to make a layout work.** A viewer must not be
    offered Share, Create PR, End session, Add repo, or an enabled composer; 404 must render as
    "not found" and never as "no permission". Nothing will fail loudly if you get this wrong —
    that is exactly why it is called out.
  - `scripts/verify-local-stack.sh` must stay at 45/0/2. It is API-level, so if a UI change breaks
    it, something structural broke.
  - Keep `TESTING-LOCALLY.md` §4 true. It names specific affordances; update its wording in
    lockstep with the UI. A testing guide describing a UI that no longer exists produces false bug
    reports.
  - Update the specs as you go. A spec that no longer matches reality is either fixed or moved to
    spec/archive/ — agents read specs as context, so a stale one actively misleads the next person.

Expect to find real bugs. Five in the last two sessions were found by running the system and none
by reading it, and two of them were controls that failed open — which look exactly like working
code. When you find one, fix it and record it rather than adjusting around it.

Finish by writing handoffs/HANDOFF-web-redesign-delivered.md in the style of its predecessors:
what you built, what you deliberately left, the debts, and what will bite the next person — plus,
explicitly, what you changed about the access-control affordances and how you verified them.
Move the delivered brief to handoffs/archive/.
