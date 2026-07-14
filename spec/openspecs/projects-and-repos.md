# Projects & Repos: registry, repo sets, and multi-repo jobs

Status: Phases A+B implemented (repo registry, projects/repos pages, task reassignment,
job read-through). Phase C (multi-repo jobs) not started.

Design stance: we don't yet know exactly how teams will organize business-level projects across
microservice repos. This spec optimizes for **flexibility and cheap iteration** — get the data
model right (repos as entities, projects as groupings), keep the single-repo path 100%
backward compatible, and let multi-repo behavior be something we try, observe, and revise.

## Problem

Today a Project *is* a repo pointer: `Project { Name, RepoUrl, Branch, DefaultModel, DefaultMode }`.

1. **No management surface.** No Projects page; repo URLs typed by hand.
2. **Tasks can't move** between projects after creation.
3. **Project ≡ repo is too rigid.** A business project routinely spans repos (order service +
   shopping-cart service). An agent working that project may need both checked out.
4. **Credentials are implicit.** `CredentialService` guesses a PAT by hostname and falls back
   to "first credential" — breaks with two orgs on the same host.

## Model

### Repo (first-class, registry-managed)

```csharp
class Repo {
    string Id;
    string Name;             // unique slug, e.g. "order-service" — also the checkout dir name
    string Url;              // clone URL, defined once here
    string DefaultBranch;
    string? CredentialName;  // explicit; null = infer by host (today's fallback)
    string Provider;         // "github" | "ado", derived from Url
    string? Description;     // shown to agents: what this repo is for
    DateTime CreatedAt;
}
```

Repos page: CRUD, credential dropdown, "verify" (server-side `ls-remote` via
`RepoBranchResolver`) before save.

### Project = grouping + repo set (no default repo)

```csharp
class Project {
    string Id;
    string Name;
    string DefaultModel;
    string DefaultMode;
}
ProjectRepos (ProjectId, RepoId)    // the project's repo set — "primary repos for this work"
```

The repo set is **quick-access scoping, not a hard boundary**: it's what jobs get cloned with
by default. An agent that discovers it needs a repo outside the set isn't forbidden — see
"registry access for agents" below.

### Task

- `ProjectId` reassignable (allowed Pending/Ready/Failed; blocked Assigned/Running — a running
  job already snapshotted its repos).
- Optional `RepoIds` (subset filter): "this task only touches order-service". Empty = inherit
  the whole project repo set.

### Job

```
task.RepoIds (if set)  ??  project repo set  →  job.Repos snapshot
```

`Job` grows a denormalized `Repos` list (name, url, branch, credentialName), replacing the
single `RepoUrl`/`Branch` pair (kept during migration). Jobs stay self-contained.

## Multi-repo job semantics (v1 rules — expect revision)

**Checkout layout.**
- Exactly one repo → today's path, unchanged: `/sandbox/repo`, env `REPO_URL`/`REPO_BRANCH`.
- Multiple repos → `/sandbox/repos/<repo.Name>` each; env `ORCHESTRA_REPOS` = JSON manifest
  `[{ name, dir, url, branch, description }]`. Worker `prepareRepo` loops the manifest.
  (Option considered: always use `/sandbox/repos/` + symlink `/sandbox/repo` for n=1; deferred —
  the branch in `prepareRepo` is small and keeps the common case untouched.)

**Branching.** Same work-branch name in every repo: `orchestra/{jobId}` (or the session branch
for remote sessions). One name across repos keeps correlation trivial for humans and tooling.

**Commits & PRs.** Per-repo, changes-only:
- Turn-boundary commit/push (`git-handoff`) loops all repos, committing and pushing only those
  with changes.
- One PR **per repo that has changes** (`JobPullRequestService` goes from one PR per job to a
  list). PR bodies cross-link the sibling PRs and the job. Job UI shows all PRs.

**Agent awareness.** The harness prompt (prompt-directives) gains a repos section rendered from
the manifest: each repo's dir, name, description, and branch, plus the rules ("commit in each
repo you change; a PR is opened per changed repo"). This is the piece most likely to need
iteration — whether agents handle cross-repo changes well is an empirical question.

**Registry access for agents (later, optional).** Expose read-only repo registry to the agent
(`orca repos list`, or manifest includes non-cloned project repos flagged `cloned: false`) so it
can request/perform an extra clone with the credentials already injected. Punt until we see a
real need; noting it so the manifest format doesn't preclude it.

**Credentials, open issue.** Sandbox auth today is one PAT per provider env (`GITHUB_PAT` /
`ADO_PAT`). Two repos on the same host needing *different* PATs requires a git credential-helper
keyed by URL instead of a single env var. v1 constraint: all repos in one job must resolve to
one credential per provider; lift later with a helper-based approach.

## Management UI

- **Repos page**: registry CRUD + credential assignment + verify.
- **Projects page**: CRUD, multi-select repos from registry, default model/mode, task/job counts.
- **Task board**: project filter/grouping; task detail gets project selector (reassignment) and
  optional repo-subset selector.
- Intelligent defaults throughout: pick a project → repo set, model, mode auto-fill; a clone URL
  is typed exactly once, at repo registration.

## Migration

1. Create `Repos`; backfill one Repo per distinct non-empty `Project.RepoUrl`.
2. Populate `ProjectRepos` (each existing project → its one backfilled repo).
3. Job creation reads through the repo set; with every existing project having exactly one repo,
   behavior is bit-for-bit today's. Drop `Project.RepoUrl/Branch` after a release.

## Suggested phasing

1. **Phase A — Repo registry:** entity, backfill, `/api/repos`, Repos page, credential
   assignment + verify. Jobs read through the (single-element) repo set.
2. **Phase B — Projects page + task reassignment:** Projects CRUD with repo multi-select, task
   project PATCH + board UI, task repo-subset filter. Multi-repo *selection* possible but jobs
   still take the first repo (or block >1) until Phase C.
3. **Phase C — multi-repo jobs (experimental):** worker manifest clone loop, per-repo
   branch/commit/push, multi-PR, prompt directives. Ship behind a project-level flag; run real
   work on it; expect to revisit the semantics above.
4. **Later:** agent registry access, per-URL credential helper, team-level grouping if projects
   alone prove insufficient.

## Open questions (deliberately unresolved)

- Do agents need an explicit "primary" repo hint for ambiguous tasks, or is the task prompt +
  repo descriptions enough?
- Cross-repo atomicity: sibling PRs can merge independently — do we need "merge together"
  tooling, or is cross-linking enough for now?
- Does `task.RepoIds` subsetting earn its keep, or do jobs always just take the project set?
- Team/business hierarchy above projects — wait for real usage pressure.
