# Prompt: fix Orchestra's developer feedback loop

Hand this to an agent or a person picking up the work. It is written to be pasted
as-is.

---

## The task

Orchestra's inner development loop is slow enough to distort how work gets done.
A recent feature — the session file explorer — took hours of wall-clock time for
roughly an hour of actual coding. The feature was not the hard part. Finding out
whether each change worked was.

Your job is to fix that. The findings, the evidence, and a proposed order are in
**[`spec/openspecs/developer-feedback-loop.md`](../spec/openspecs/developer-feedback-loop.md)**.
Read it first — it was written from a real session and every claim in it has a
concrete cost attached.

## What "done" looks like

The spec's acceptance criteria, in short:

- A source change is provably good or bad **locally in under 60 seconds**.
- A red CI build **names its cause in its own log**. Always.
- The TS suite is **green on Windows and Linux** on a clean checkout.
- A `.tsx` change is visible in a browser in **under 5 seconds**, no container build.
- Provisioning 100 sequential local sessions does not exhaust the port range.

## Where to start

Item 1 is already done (commit `42e682b`): the pipeline runner now streams step
output when nothing is listening to its events. Before that fix, a failing CI
step printed exactly one line — `[fail] test-ts exited 1` — and nothing about
which test failed. Verify it still holds, then start at item 2.

Items 2 and 3 are the cheapest and unblock everything else:

- **`scripts/test-ts.sh` stops at the first failing package.** `set -e` plus
  sequential calls means one failure hides the other five packages. Run all of
  them, accumulate, report together, exit non-zero if any failed.
- **At least eight tests fail on Windows only** — path separators in
  `Orchestra.Pipeline` (`resolveSandboxToolsDir`, `discoverRepo`) and backslash
  escaping in `git-env.test.ts`. Because "6 failed" is the *expected* local
  state, a seventh failure is invisible. Either fix them or skip them on Windows
  with a stated reason.

Answer the spec's first open question before item 3: **is Windows a supported
development platform for this repo?** If yes, those failures are bugs. If no, say
so in the README. The ambiguity is itself costing time.

Item 4 — a Vite dev mode that proxies `/api` to `localhost:5013` — is the single
largest win for anyone touching the web app. Today every UI change requires
`docker compose build api` (2–4 minutes) because the SPA is compiled into the API
image.

## How to check your work

The honest test is not a green suite. It is this: **make a one-line change to a
`.tsx` file, a `.ts` file, and a `.cs` file, and time how long until you know
whether each one worked.** Write those three numbers down before you start and
after you finish. If they have not moved, the work is not done regardless of what
the checklist says.

For CI specifically: push a deliberately broken test and confirm the CI log names
the test and the assertion. That is the whole point of item 1, and it is worth
re-proving after any change to the runner.

## Things worth knowing before you touch anything

- **The pipeline runner's contract model is fine.** Its output handling was not.
  Do not rewrite it; the problem was that `executeStep` pipes stdout/stderr to
  produce events, and `orca pipeline run` never passed an event handler, so the
  output went nowhere.
- **`verify-local-stack.sh` (45 assertions) and `verify-session-files.sh` (25)
  are genuinely valuable and should not be made faster by weakening them.** They
  provision real sandboxes and run a real model turn; minutes is the honest cost.
  The fix is tiering — a fast no-sandbox tier for the inner loop, the full run
  before push. `verify-session-files.sh` earned its keep by catching a bug where
  a still-provisioning sandbox was reported to the user as gone.
- **The local stack leaks worker containers.** `DockerSandboxService` allocates
  ports from 18765 upward and never reaps exited containers, so after ~40 sessions
  provisioning fails with `port is already allocated` — surfacing as
  `status=Failed` with a **null** `errorMessage`, which is its own small bug.
  `docker ps -a | grep orchestra-worker- | xargs docker rm -f` is the workaround.
- **Four bugs in the file explorer were invisible to both unit tests and a
  25-assertion API-level end-to-end script**, and appeared only in a real browser:
  a multi-file patch crashed the whole page, a fresh options object per render
  froze the tab, a beta tree component rendered nothing, and a pending read
  showed a blank pane. Item 7 (Playwright cover for the session view) is the
  answer, and five tests would have caught all four.

## What not to do

- Don't chase the number of tests. The suite is small and mostly fast; the
  problem is latency and signal quality, not volume.
- Don't add more end-to-end coverage before the fast tier exists. It will make
  the loop slower, which is the thing being fixed.
- Don't remove the Windows-only failing tests to make the suite green. Fix them
  or skip them explicitly with a reason. Deleting them loses real coverage on the
  platform CI actually runs.
