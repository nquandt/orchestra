/**
 * The built-in Overview canvas, after the agreed screen drafts: ask the lead, my threads (or everyone's), work in
 * flight (agent runs and pull requests), what agents finished, and the repositories. It is an ordinary canvas
 * document and runs in the same sandboxed frame as a person's canvas, so the default Overview proves the host.
 * A person can copy it ("Copy to my canvases") and change it.
 */
import type { CanvasDocument } from "@orchestra/orchestra-contract";

const markup = `<div class="o-overview">
  <o-ask-lead prompt="Ask the {{ $project.name }} lead" label="Ask the lead" button="Ask"></o-ask-lead>
  <div class="o-ask-hints">Try <button type="button" on:click="$askLead('What is blocked?')">What is blocked?</button> · <button type="button" on:click="$askLead('Plan the next release')">Plan the next release</button> · <button type="button" on:click="$askLead('Summarise this week')">Summarise this week</button></div>

  <div class="o-grid" style="margin-top:48px">
    <section class="o-section">
      <h2 class="o-card-title">{{ lens == 'all' ? 'Threads' : 'My threads' }}<span class="o-section-actions">
        <span class="o-segmented" role="group" aria-label="Show">
          <button aria-pressed="{{ lens != 'all' ? 'true' : 'false' }}" on:click="$save('lens', 'mine')">Mine</button>
          <button aria-pressed="{{ lens == 'all' ? 'true' : 'false' }}" on:click="$save('lens', 'all')">Everyone</button>
        </span>
        <button type="button" class="o-section-link" on:click="$navigate('threads')">All threads</button>
      </span></h2>
      <o-list empty="{{ $loading.threads ? 'Loading…' : 'No open threads' }}">
        <for each="threads" as="thread"><o-thread thread="{{ thread }}"></o-thread></for>
      </o-list>
    </section>

    <section class="o-section">
      <h2 class="o-card-title">Work in flight<button type="button" class="o-section-link" on:click="$navigate('work')">Work</button></h2>
      <o-list empty="{{ $loading.runs || $loading.works ? 'Loading…' : 'No work in flight' }}">
        <for each="runs" as="run">
          <li class="o-row o-link" tabindex="0" role="link" on:click="$navigate({ workItem: run.itemId })">
            <o-status state="{{ run.waiting > 0 ? 'needs-you' : 'running' }}" size="14"></o-status>
            <span class="o-title">{{ run.title }}</span>
            <span class="o-kind">Run</span>
            <if test="run.waiting > 0"><o-status state="needs-you" label="Needs you" width="112"></o-status></if>
            <else><o-status state="running" time="{{ run.startedAt }}" width="112"></o-status></else>
          </li>
        </for>
        <for each="$take(openPulls, 6)" as="pr">
          <li class="o-row o-link" tabindex="0" role="link" on:click="$navigate({ workItem: pr.itemId })">
            <o-status state="in-review" size="14"></o-status>
            <span class="o-title">{{ pr.title }}</span>
            <span class="o-kind">{{ pr.repositoryName }}</span>
            <o-status state="in-review" label="In review"></o-status>
          </li>
        </for>
        <for each="works" as="item">
          <li class="o-row o-link" tabindex="0" role="link" on:click="$navigate({ workItem: item.id })">
            <o-status state="ready" size="14"></o-status>
            <span class="o-title">{{ item.title }}</span>
            <span class="o-kind">Work</span>
            <o-status state="ready" label="Ready"></o-status>
          </li>
        </for>
      </o-list>
    </section>

    <section class="o-section">
      <h2 class="o-card-title">Finished by agents<span class="o-section-meta">Last 8 weeks · {{ $plural(finished.total, 'item', 'items') }}</span></h2>
      <o-chart type="bar" data="{{ finished.buckets }}" x="start" y="count" label="Work items finished by agents, by week" height="128" empty="No data yet"></o-chart>
    </section>

    <section class="o-section">
      <h2 class="o-card-title">Repositories<span class="o-section-meta">{{ $plural($len(repos), 'repo', 'repos') }}</span></h2>
      <o-list empty="{{ $loading.repos ? 'Loading…' : 'This project has no repositories yet.' }}">
        <for each="repos" as="repo">
          <li class="o-row">
            <o-repo-icon></o-repo-icon>
            <span class="o-title" title="{{ repo.repo }}">{{ repo.repo }}</span>
            <span class="o-meta o-branch">{{ repo.baseBranch ? repo.baseBranch : '—' }}</span>
            <if test="!repo.verified"><o-status state="failed" label="Not reached" width="112"></o-status></if>
            <else>
              <if test="repo.ci == 'failing'"><o-status state="failed" label="CI failing" width="112"></o-status></if>
              <else><if test="repo.openPullRequests > 0"><span class="o-meta">{{ $plural(repo.openPullRequests, 'open PR', 'open PRs') }}</span></if><else><span class="o-meta">No open PRs</span></else></else>
            </else>
          </li>
        </for>
      </o-list>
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
    works: { query: "workItems", params: { state: "ready", limit: 8 } },
    pulls: { query: "pullRequests", params: { limit: 20 } },
    repos: "repoHealth",
    finished: { query: "metrics.completedByAgent", params: { days: 49, bucket: "week" } },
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
  needs: ["threads", "agentRuns", "workItems", "pullRequests", "repoHealth", "metrics.completedByAgent"],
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
