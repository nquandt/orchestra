/**
 * The built-in Overview canvas, after the agreed screen drafts: ask the lead, my threads (or everyone's), work in
 * flight (agent runs and pull requests), what agents finished, and the repositories. It is an ordinary canvas
 * document and runs in the same sandboxed frame as a person's canvas, so the default Overview proves the host.
 * A person can copy it ("Copy to my canvases") and change it.
 */
import type { CanvasDocument } from "@orchestra/orchestra-contract";

const markup = `<div class="o-stack">
  <o-ask-lead prompt="Ask the {{ $project.name }} lead…" label="Ask the lead" button="Ask"></o-ask-lead>

  <div class="o-row-flex" style="justify-content:space-between">
    <div class="o-row-flex">
      <if test="$len(inbox) > 0">
        <button class="o-button o-ghost" on:click="$navigate('inbox')"><span class="o-dot o-tone-warn"></span>{{ $plural($len(inbox), 'item needs', 'items need') }} you</button>
      </if>
    </div>
    <span class="o-segmented" role="group" aria-label="Show">
      <button aria-pressed="{{ lens != 'all' ? 'true' : 'false' }}" on:click="$save('lens', 'mine')">Mine</button>
      <button aria-pressed="{{ lens == 'all' ? 'true' : 'false' }}" on:click="$save('lens', 'all')">Everyone</button>
    </span>
  </div>

  <div class="o-grid">
    <section class="o-card">
      <h2 class="o-card-title">{{ lens == 'all' ? 'Threads' : 'My threads' }}<button class="o-button o-ghost" on:click="$navigate('threads')">All threads</button></h2>
      <o-list empty="{{ $loading.threads ? 'Loading…' : 'No open threads' }}">
        <for each="threads" as="thread"><o-thread thread="{{ thread }}"></o-thread></for>
      </o-list>
    </section>

    <section class="o-card">
      <h2 class="o-card-title">In flight <span class="o-meta">agent runs and pull requests</span></h2>
      <o-list empty="{{ $loading.runs ? 'Loading…' : 'No agent is running' }}">
        <for each="runs" as="run">
          <li class="o-row o-link" tabindex="0" role="link" on:click="$navigate({ workItem: run.itemId })">
            <span class="o-dot {{ run.waiting > 0 ? 'o-tone-warn' : 'o-tone-ok' }}"></span>
            <span class="o-badge">Run</span>
            <span class="o-title">{{ run.title }}</span>
            <span class="o-meta">{{ run.waiting > 0 ? 'Needs you' : 'try ' + run.try + ' · ' + $relTime(run.startedAt) }}</span>
          </li>
        </for>
        <for each="$take(openPulls, 6)" as="pr">
          <li class="o-row o-link" tabindex="0" role="link" on:click="$navigate({ workItem: pr.itemId })">
            <span class="o-dot o-tone-info"></span>
            <span class="o-badge">PR</span>
            <span class="o-title">{{ pr.title }}</span>
            <span class="o-meta">{{ pr.repository }}#{{ pr.number }}{{ pr.draft ? ' · draft' : '' }}</span>
          </li>
        </for>
      </o-list>
    </section>

    <section class="o-card">
      <h2 class="o-card-title">Finished by agents <span class="o-meta">{{ $plural(finished.total, 'item', 'items') }} in 6 weeks</span></h2>
      <o-chart type="bar" data="{{ finished.buckets }}" x="start" y="count" label="Work items that agents submitted for review, by week" height="140" empty="No data yet"></o-chart>
    </section>

    <section class="o-card">
      <h2 class="o-card-title">Repos</h2>
      <if test="$len(repos) == 0"><p class="o-empty">{{ $loading.repos ? 'Loading…' : 'This project has no repositories yet.' }}</p></if>
      <else>
        <table>
          <thead><tr><th>Name</th><th title="Orchestra does not know the CI state yet">CI</th><th title="Orchestra does not know the deploy state yet">Live</th><th>Open PRs</th></tr></thead>
          <tbody>
            <for each="repos" as="repo">
              <tr>
                <td title="{{ repo.repo }}">{{ repo.name }}<if test="!repo.verified"> <o-badge tone="warn" label="not reached"></o-badge></if></td>
                <td class="o-meta">–</td>
                <td class="o-meta">–</td>
                <td>{{ repo.openPullRequests }}</td>
              </tr>
            </for>
          </tbody>
        </table>
      </else>
    </section>
  </div>
</div>`;

const script = `export default {
  state() {
    return { lens: "mine" };
  },
  queries: {
    threads: { query: "threads", params: (ctx) => ({ who: ctx.state.lens === "all" ? "all" : "mine", limit: 8 }) },
    runs: { query: "agentRuns", params: { state: "running", limit: 8 } },
    pulls: { query: "pullRequests", params: { limit: 20 } },
    inbox: "inbox",
    repos: "repoHealth",
    finished: { query: "metrics.completedByAgent", params: { days: 42, bucket: "week" } },
  },
  computed: {
    openPulls: (ctx) => (ctx.pulls || []).filter((pr) => pr.active),
  },
};
`;

export const BUILTIN_CANVAS: CanvasDocument = {
  kind: "orchestra.canvas",
  version: 1,
  name: "Overview",
  description: "The built-in Overview: ask the lead, threads, work in flight, what agents finished, and the repositories.",
  markup,
  script,
  needs: ["threads", "agentRuns", "pullRequests", "inbox", "repoHealth", "metrics.completedByAgent"],
};

/** A small start for a new canvas in the code view. */
export const STARTER_CANVAS: CanvasDocument = {
  kind: "orchestra.canvas",
  version: 1,
  name: "My canvas",
  markup: `<section class="o-card">
  <h2 class="o-card-title">Ready work</h2>
  <o-list empty="Nothing is ready">
    <for each="workItems" as="item"><o-work-item item="{{ item }}"></o-work-item></for>
  </o-list>
</section>`,
  needs: ["workItems"],
};
