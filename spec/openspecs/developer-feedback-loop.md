# OpenSpec: The developer feedback loop — why a small change takes hours

**Status:** Items 1-7 implemented 2026-08-04. Two new defects (8, 9) found *while* implementing.
**Owner:** unassigned
**Date:** 2026-08-04

## Summary

Adding the session file explorer took **hours of wall-clock time for roughly an
hour of actual work**. The feature was not the hard part. The hard part was that
after nearly every change, finding out whether it worked took between four
minutes and a full round-trip through CI — and several of those round-trips
returned no usable information at all.

This spec catalogues the specific defects that produced that, each with the
evidence from that session, and proposes fixes ordered by how much time they give
back per unit of work.

The goal is a stated target: **a source change should be provably good or bad in
under 60 seconds locally, and a red CI build should name its cause in its own
log.** Neither holds today.

## Problem

### The measured cost

From one feature, in order:

| What happened | Cost | Why |
|---|---|---|
| Rebuild API image to test a one-line API change | ~4 min × 6 | The SPA is built inside the API image; any change to either forces a full image build |
| CI failed with no diagnosable output | 3 rounds | The pipeline runner captured step output and printed only `[fail] test-ts exited 1` |
| Reproduce a Linux-only failure | ~20 min | No local way to run the suite as CI runs it; hand-built a container each time |
| Discover a UI bug that unit tests could not see | 5 rounds | No browser-level test of the session view exists |
| Full local regression | ~6 min | `verify-local-stack.sh` + `verify-session-files.sh` both provision real sandboxes |
| Agent test suite | 362s | Three tests hung 120s each on GPG (fixed in this branch) |

None of these is individually outrageous. Together they mean the loop between
"change a line" and "know whether it worked" is measured in minutes, and the loop
to "know whether CI agrees" is measured in tens of minutes.

### Defect 1 — a failing step did not say why *(fixed 2026-08-04, commit 42e682b)*

`executeStep` pipes stdout and stderr in order to convert them into
`pipeline.step.output` events. `orca pipeline run` passes no `onEvent`, so those
events were discarded. A red CI build's entire diagnostic content was:

```
[run] test-ts: ./scripts/test-ts.sh
[fail] test-ts exited 1 (4795ms)
```

**This is the single highest-cost defect in the list**, because it converts every
CI failure into an independent investigation. Fixed by falling back to the
console when no handler is listening — but the class of bug (output routed to a
consumer that may not exist) should be checked for elsewhere.

### Defect 2 — `test-ts.sh` stops at the first failing package

`set -euo pipefail` plus sequential `run_pkg_tests` calls means one failure in
`Orchestra.Agent` hides the state of the five packages after it. During this
session that produced two wasted rounds: a fix was made, CI still failed, and it
was not clear whether that was the same failure or the next one.

**Proposed:** run every package, accumulate failures, report them together, exit
non-zero if any failed.

### Defect 3 — no way to run the suite the way CI runs it

CI is Linux; primary development here is Windows. The suite has **at least eight
tests that fail on Windows only** — path separators in `Orchestra.Pipeline`
(`resolveSandboxToolsDir`, `discoverRepo`), backslash escaping in
`git-env.test.ts`. They are known and documented, which means the local signal is
permanently noisy: "6 failed" is the *expected* state, so a seventh failure is
invisible.

During this session, diagnosing the CI failure required hand-building a Docker
container, copying the tree without `node_modules`, running `bun install`, and
installing Node — about 20 minutes, repeated three times with variations.

**Proposed:** `scripts/test-ts.sh --linux` (or `scripts/ci-local.sh`) that runs
the exact CI suite in a container, with a warm cached image. Target: under 90
seconds after the first run.

**Also proposed:** fix the Windows-only failures, or mark them skipped on Windows
with a reason. A permanently-red local suite trains everyone to ignore it.

### Defect 4 — the SPA is rebuilt through a Docker image

Every web change required `docker compose build api` (~2–4 min) because the SPA
is compiled into the API image. Vite's dev server exists and would make this
instant, but the local stack serves the built SPA from the API container, so the
dev loop for UI work is a container build.

**Proposed:** a documented dev mode where `vite dev` proxies `/api` to
`localhost:5013`. Target: sub-second UI iteration.

### Defect 5 — no browser-level test of the session view

Four bugs in this feature were invisible to unit tests and to a 25-assertion
API-level end-to-end script, and appeared only on a real page:

- `PatchDiff` throws on a multi-file patch, taking the whole page down
- a fresh options object per render froze the tab
- `@pierre/trees` rendered zero rows
- a pending file read rendered a blank pane

Every one was found by hand in Chrome. There is no automated equivalent, so
the next such bug will also be found by hand — or by a user.

**Proposed:** a small Playwright suite against the local stack covering the
session view: transcript renders, panel opens, tree lists files, a file opens, a
multi-file diff renders. Five tests would have caught all four bugs above.

### Defect 6 — the local stack is the only integration environment, and it is slow

`verify-local-stack.sh` (45 assertions) and `verify-session-files.sh` (25) both
provision real Docker sandboxes and, for the latter, run a real model turn. They
are genuinely valuable — `verify-session-files.sh` found the provisioning-status
bug — but at ~3 and ~6 minutes they are not part of an inner loop.

**Proposed:** split each into a fast tier (no sandbox: authorization, validation,
error paths — target 15s) and a full tier. Run fast on every change, full before
push.

### Defect 7 — stale sandbox containers exhaust the local port range

`DockerSandboxService` allocates ports from 18765 upward and never reaps exited
containers. After ~40 sessions, provisioning fails with `port is already
allocated`, presenting as `status=Failed` with a null `errorMessage`. Cost this
session: one confused debugging round, then `docker rm -f` on 42 containers.

**Proposed:** reap exited worker containers on provision, or allocate by probing
for a free port rather than incrementing.

### Defect 8 — a dev server can attach to the wrong application, silently *(found 2026-08-04)*

Found while writing the Playwright suite for defect 5, which is the uncomfortable part: the fix for
one feedback-loop defect introduced another, in the same session.

The suite used Vite's default port (5173) with Playwright's `reuseExistingServer: true`. Another
project on the machine already held that port. Playwright attached to it and ran the entire suite
against **a different application**. Every assertion failed with `element(s) not found` — which is
indistinguishable from "your feature is broken". Cost: about 30 minutes.

The same trap is one command wide for a human: `bun run dev` defaults to 5173, Vite silently moves
to the next free port when it is taken, and `TESTING-LOCALLY.md` had just been updated — in this
session — to tell people to open 5173.

This is the same class as defect 1: **the signal is routed somewhere that may not be what you
think, and the failure message describes the symptom rather than the routing.**

**Fixed:**
- `strictPort: true` in `vite.config.ts` — a clash now fails loudly instead of relocating.
- An identity preflight in `verify-local-stack.sh`, `verify-session-files.sh` and the Playwright
  suite: each asserts `/api/health` reports `Orchestra.Api`, and the browser suite additionally
  asserts the served document is the Orchestra SPA. Verified in both directions — the guards fire
  against a decoy server and stay quiet against the real stack.
- Playwright uses a dedicated port (5199) and never reuses an existing server.

**The general rule this earns:** any check that talks to a port must assert *what answered*, not
merely *that something answered*. Reachability is not identity.

### Defect 9 — leaked sandboxes exhaust the Service Bus emulator, and the UI blames the stream

Defect 7 identified port exhaustion from *exited* containers. There is a second, worse resource:
every **running** sandbox holds a Service Bus emulator connection, and nothing reaps those, because
a running sandbox is a live session that the API must not kill. Verification runs are the main
source — each provisions sessions, and a run that fails partway leaves them live.

Past the namespace quota, `POST /api/sessions/{id}/fs/request` fails with `ConnectionsQuotaExceeded
for namespace sbemulatorns`. The browser reports:

> The sandbox did not answer in time. It may have shut down, or the event stream may have dropped.

Nothing shut down and no stream dropped. This message sent this session chasing a suspected SSE
buffering bug in the Vite dev proxy — the wrong subsystem entirely — until the underlying API error
was read directly. 17 sandboxes had leaked.

**Fixed:** `scripts/reap-sandboxes.sh` (`--all --reset-bus`), and the symptom is now the first row
of the troubleshooting table in `TESTING-LOCALLY.md`, naming the real cause.

**Still open:** the misleading client message itself. `useSessionFs` reports a generic timeout
because it only knows the reply never arrived; the actionable error existed at the API and was
discarded. Worth a follow-up — it is defect 1 again, one layer up.

## Goals

- A source change is provably good or bad **locally in under 60 seconds**.
- A red CI build **names its cause in its own log**, always.
- The local suite is **green when the code is good**, on every supported OS.
- UI changes are visible **without a container build**.
- Browser-level behaviour has **automated cover**.

## Non-goals

- Making the full local stack fast. It provisions real sandboxes and runs real
  models; minutes is the honest cost. The fix is tiering, not speeding it up.
- Replacing the pipeline runner. Its contract model is sound — its output
  handling was not.

## Proposed order

Ordered by time-returned per unit of effort:

1. ~~Stream step output when nothing is listening~~ **done** (42e682b)
2. `test-ts.sh` reports all packages, not just up to the first failure — hours
3. Fix or skip the Windows-only failures, so local green means something — hours
4. Vite dev mode for UI work — half a day, and it is the largest single win for
   anyone working on the web app
5. Reap stale sandbox containers — an hour
6. Fast/full tiering of the verification scripts — a day
7. Playwright cover for the session view — a day or two

## Acceptance criteria

- `bash scripts/test-ts.sh` reports every package's result in one run, and its
  exit code reflects whether any failed.
- A deliberately broken test produces a CI log naming the test and the assertion.
- On a clean checkout, the TS suite is green on both Windows and Linux.
- A change to a `.tsx` file is visible in a browser in under 5 seconds without a
  container build.
- A fast verification tier completes in under 30 seconds and is documented as the
  pre-commit check.
- Provisioning 100 sequential local sessions does not exhaust the port range.

## Open questions

- ~~Is Windows a supported development platform for this repo?~~ **Answered: yes.**
  Stated in the README. The Windows-only failures were therefore bugs, and all
  seven were real cross-platform defects rather than test noise — sandbox paths
  built with the platform separator, and repo-relative paths keyed and
  depth-counted on "/" but built with `\`. Fixed in 2f05df3.
- Should CI run the local-stack regression on every PR, or only on merge? It
  currently runs on PRs (5m24s) and passed throughout this work, so it is not on
  the critical path — but it will be as the suite grows.
