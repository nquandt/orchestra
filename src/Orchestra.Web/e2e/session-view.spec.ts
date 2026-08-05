import { test, expect, type Page, type Route } from '@playwright/test'

/**
 * Browser cover for the session view and its file explorer.
 *
 * Every assertion here corresponds to a bug that shipped and that neither the unit tests nor the
 * 25-assertion API-level script could see, because each was a *rendering* fact:
 *
 *   - a multi-file patch threw inside PatchDiff and took the whole page down
 *   - a fresh options object per render re-subscribed forever and froze the tab
 *   - the beta tree component rendered zero rows against a correct API response
 *   - a pending file read rendered a blank pane that read as broken rather than loading
 *
 * The page-error listener installed in beforeEach is load-bearing, not decoration: it is what
 * would have caught the first of those, and it fails the test no matter which assertion is running.
 */

const API = process.env.E2E_API_URL || 'http://localhost:5013'
const SUBJECT = 'local-owner'
const REPO_URL = 'git://git-fixture/fixture.git'

const authHeaders = {
  'X-Local-Dev-Subject': SUBJECT,
  'Content-Type': 'application/json',
}

/**
 * Raised when the environment cannot host a live sandbox at all.
 *
 * The harness builds a FoundryClient before it can serve anything, so with no credentials NO
 * worker survives startup and every session goes straight to Failed. That is a fact about the
 * machine, not about the page under test, and reporting it as a rendering failure sends whoever
 * reads the run hunting for a bug in the transcript. The suite skips instead — the same posture
 * `scripts/verify-session-files.sh` takes for the tier it cannot drive.
 */
class NoSandboxAvailable extends Error {}

/** Whether the worker can start at all here. Resolved once, from a session's own failure. */
async function sandboxUnavailableReason(id: string): Promise<string | null> {
  const res = await fetch(`${API}/api/sessions/${id}/event-log`, { headers: authHeaders })
  if (!res.ok) return null
  const events = (await res.json()) as Array<{ data?: string }>
  const blob = events.map((e) => e.data ?? '').join('\n')
  return /Foundry config not found|No chat-capable Foundry deployments/i.test(blob)
    ? 'the worker has no Foundry credentials, so no sandbox survives startup'
    : null
}

/** Create a session against the local stack and wait until its sandbox is attachable. */
async function createRunningSession(title: string): Promise<string> {
  const res = await fetch(`${API}/api/sessions`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({ repoUrl: REPO_URL, branch: 'main', prompt: '', title }),
  })
  if (!res.ok) throw new Error(`POST /api/sessions -> ${res.status} ${await res.text()}`)
  const id = ((await res.json()) as { id?: string }).id
  if (!id) throw new Error('POST /api/sessions returned no id')

  // Wait for the status, not just for a container to exist: a container is up several seconds
  // before the session leaves Provisioning, and racing that gap is what produced five false
  // failures in the API-level script.
  const deadline = Date.now() + 180_000
  while (Date.now() < deadline) {
    const s = await fetch(`${API}/api/sessions/${id}`, { headers: authHeaders })
    const status = ((await s.json()) as { status?: string }).status ?? ''
    if (status === 'Running' || status === 'WaitingHuman' || status === 'Paused') {
      // Attachable is not the same as alive. A worker missing its Foundry config still starts,
      // clones, reports itself running, and *then* dies — so the status flips to Running and the
      // sandbox is gone moments later. Checking only the status here let the first two tests pass
      // (they need the page, not the sandbox) and the third hang for 90 seconds waiting for an
      // fs_list nothing would ever answer. The worker writes its reason before it exits, so by
      // the time the status is Running the event log already knows.
      const reason = await sandboxUnavailableReason(id)
      if (reason) throw new NoSandboxAvailable(reason)
      return id
    }
    if (status === 'Failed' || status === 'Cancelled' || status === 'Completed') {
      // Distinguish "this machine cannot run a sandbox" from "provisioning is broken". Only the
      // first is a skip, and it is read from the session's own event log rather than assumed.
      const reason = await sandboxUnavailableReason(id)
      if (reason) throw new NoSandboxAvailable(reason)
      throw new Error(`session ${id} reached ${status} before it was attachable`)
    }
    await new Promise((r) => setTimeout(r, 1000))
  }
  throw new Error(`session ${id} never became attachable within 180s`)
}

async function endSession(id: string): Promise<void> {
  await fetch(`${API}/api/sessions/${id}`, { method: 'DELETE', headers: authHeaders }).catch(() => {})
}

/** Sign in as the seeded owner before any app code runs. */
async function signIn(page: Page): Promise<void> {
  await page.addInitScript((subject) => {
    localStorage.setItem('orchestra.localDevSubject', subject)
    // Start with the panel closed so the "opens the panel" test is actually testing the toggle.
    localStorage.setItem('orchestra.showSessionFiles', 'false')
  }, SUBJECT)
}

async function openFilesPanel(page: Page): Promise<void> {
  await page.getByTestId('toggle-files').click()
  await expect(page.getByTestId('session-files')).toBeVisible()
  // The panel opens on the Changes tab; the live tree is behind the Files tab.
  await page.getByTestId('tab-files').click()
}

/**
 * Prove we are talking to Orchestra before asserting anything about it.
 *
 * This suite was first written against Vite's default port with `reuseExistingServer`, and
 * Playwright happily attached to an unrelated project's dev server that already held it. Every
 * assertion then failed with "element(s) not found" — which reads exactly like a broken feature
 * and cost about half an hour. "Something answered on the port" is not "the app under test
 * answered on the port", and the difference is invisible in the failure message unless it is
 * checked explicitly, first, once.
 */
async function assertTalkingToOrchestra(page: Page): Promise<void> {
  // /api/health, not /health: the latter is the plain-text liveness probe and carries no
  // identity at all, which would make this guard fire on a perfectly good stack.
  const health = await fetch(`${API}/api/health`).catch(() => null)
  // Parsing defensively is the whole point: the thing that held the port served HTML, and letting
  // `.json()` throw would replace this diagnosis with a SyntaxError about a '<' character.
  const service = health?.ok
    ? await health
        .json()
        .then((b) => (b as { service?: string })?.service)
        .catch(() => undefined)
    : undefined
  if (service !== 'Orchestra.Api') {
    throw new Error(
      `${API}/api/health identifies as "${service ?? '<unreachable>'}", not Orchestra.Api — ` +
        `something else is holding that port. Set E2E_API_URL, or free it.`,
    )
  }

  // Identify the SPA by its document title, which index.html sets and which is therefore true
  // before any app code runs and regardless of sign-in state. An earlier version of this guard
  // looked for a nav link, which is only present once signed in — so it condemned a perfectly
  // good dev server for showing the sign-in screen. A preflight that cries wolf is worse than no
  // preflight, because the next person learns to skip past it.
  await signIn(page)
  await page.goto('/sessions')
  const title = await page.title()
  if (title !== 'orchestra-web') {
    throw new Error(
      `The dev server at ${page.url()} is serving "${title}", not the Orchestra SPA ` +
        `("orchestra-web"). Another Vite project is almost certainly holding the port — set E2E_PORT.`,
    )
  }
  // …and that it actually boots, rather than serving an Orchestra index.html that then dies.
  await expect(page.getByRole('link', { name: 'Orchestra home' })).toBeVisible()
}

test.describe('session view', () => {
  let sessionId: string
  /** Set when the machine cannot host a sandbox at all — every test then skips with the reason. */
  let unavailable: string | null = null
  const pageErrors: Error[] = []

  test.beforeAll(async ({ browser }) => {
    const page = await browser.newPage()
    try {
      await assertTalkingToOrchestra(page)
    } finally {
      await page.close()
    }
    try {
      sessionId = await createRunningSession('Playwright session view')
    } catch (err) {
      // Only the environmental case is swallowed. A provisioning failure for any other reason
      // still throws here and still fails the run — this suite is the only place a rendering
      // regression can be caught, and a blanket try/catch would quietly retire it.
      if (!(err instanceof NoSandboxAvailable)) throw err
      unavailable = err.message
    }
  })

  test.afterAll(async () => {
    if (sessionId) await endSession(sessionId)
  })

  test.beforeEach(async ({ page }) => {
    test.skip(unavailable !== null, `no live sandbox: ${unavailable}`)
    pageErrors.length = 0
    // An uncaught render error is the failure mode that took the whole page down. React's error
    // boundaries can hide it visually; this cannot be hidden.
    page.on('pageerror', (err) => pageErrors.push(err))
    await signIn(page)
  })

  test.afterEach(() => {
    expect(pageErrors.map((e) => e.message)).toEqual([])
  })

  test('the transcript renders', async ({ page }) => {
    await page.goto(`/sessions/${sessionId}`)
    await expect(page.getByTestId('session-transcript')).toBeVisible()
    // The composer note names the phase, which only appears once the client has actually attached
    // — an unattached page shows the same empty transcript as a broken one.
    await expect(page.getByTestId('session-transcript')).not.toBeEmpty()
  })

  test('the files panel opens', async ({ page }) => {
    await page.goto(`/sessions/${sessionId}`)
    await expect(page.getByTestId('session-files')).toHaveCount(0)
    await openFilesPanel(page)
  })

  test('the tree lists the workspace', async ({ page }) => {
    await page.goto(`/sessions/${sessionId}`)
    await openFilesPanel(page)

    // The first fs_list against a cold sandbox is a real round trip through Service Bus to a
    // worker that may still be finishing its clone, and it has been observed taking over 20s.
    // That is a slow product, not a broken one, so it gets its own longer timeout rather than
    // inflating the global one and hiding genuine hangs elsewhere.
    await expect(page.getByTestId('file-tree')).toBeVisible({ timeout: 90_000 })

    // The beta tree component returned a correct response and rendered zero rows. Asserting the
    // container exists would have passed then; asserting a named fixture file is what catches it.
    await expect(page.getByTestId('file-tree-node-hello.txt')).toBeVisible()
    await expect(page.getByTestId('file-tree-node-README.md')).toBeVisible()
  })

  test('a file opens and shows its contents', async ({ page }) => {
    await page.goto(`/sessions/${sessionId}`)
    await openFilesPanel(page)

    // Same cold-sandbox allowance as the tree test: wait for the tree before clicking into it, so
    // a slow first fs_list fails as "the tree never arrived" rather than as a click timeout.
    await expect(page.getByTestId('file-tree')).toBeVisible({ timeout: 90_000 })
    await page.getByTestId('file-tree-node-hello.txt').click()

    const pane = page.getByTestId('file-pane')
    // The pending read used to render nothing at all. Whatever it says, it must never be blank,
    // and it must arrive at the file's real content.
    await expect(pane).not.toBeEmpty()
    await expect(pane).toContainText('hello')
  })

  test('a multi-file diff renders every file', async ({ page }) => {
    // The turn summary this drives is produced by a real agent turn, which needs a live model.
    // Rather than make browser cover depend on FOUNDRY_* being configured, the persisted event
    // log is intercepted and one extra fs_changes entry appended. Everything downstream is the
    // product: the real parse, the real hook, the real splitPatchByFile, the real PatchDiff. That
    // renderer throwing on a two-file patch is the bug being pinned.
    const diff = [
      'diff --git a/hello.txt b/hello.txt',
      'index 0000001..0000002 100644',
      '--- a/hello.txt',
      '+++ b/hello.txt',
      '@@ -1 +1,2 @@',
      ' hello',
      '+world',
      'diff --git a/README.md b/README.md',
      'index 0000003..0000004 100644',
      '--- a/README.md',
      '+++ b/README.md',
      '@@ -1 +1,2 @@',
      ' # Orchestra local fixture repository',
      '+a second changed file',
      '',
    ].join('\n')

    await page.route('**/api/sessions/*/event-log', async (route: Route) => {
      const response = await route.fetch()
      const entries = (await response.json()) as Array<Record<string, unknown>>
      entries.push({
        id: 'e2e-fs-changes',
        eventType: 'fs_changes',
        data: JSON.stringify({
          type: 'fs_changes',
          files: [
            { path: 'hello.txt', status: 'modified' },
            { path: 'README.md', status: 'modified' },
          ],
          diff,
          truncated: false,
          at: 1_700_000_000,
          reason: 'e2e',
        }),
      })
      await route.fulfill({ response, json: entries })
    })

    await page.goto(`/sessions/${sessionId}`)
    await page.getByTestId('toggle-files').click()
    await expect(page.getByTestId('session-files')).toBeVisible()
    // The Changes tab is the default; assert on it directly.
    const changes = page.getByTestId('changes-pane')
    await expect(changes).toBeVisible()
    await expect(changes).toContainText('2 files changed')

    // One PatchDiff per file. A single block means the split silently collapsed them; zero means
    // the renderer threw, which is the original bug.
    await expect(page.getByTestId('patch-diff')).toHaveCount(2)
    await expect(changes).toContainText('world')
    await expect(changes).toContainText('a second changed file')
  })
})
