# Sandbox Commit Strategy — AI-Generated Messages

## Overview

Sandboxes now generate clear, descriptive commit messages using a dedicated agent session instead of relying on the job prompt. This improves commit quality and keeps the main agent's context uncluttered.

**Status:** Active  
**Components:** Worker (`commit-strategy.ts`), Agent (`git_commit` tool)  
**Contexts:** Sandbox commits only (TUI can use independently via `/commit`)

---

## Problem

Previously, commits in sandboxes used the job prompt as the subject line — often a broad instruction like "implement feature X" rather than a concise description of the actual changes made. This produced low-quality commit history.

```
[orchestra:job-123] Your task is to refactor the API response handler...
```

Developers reviewing the commit log had to read the full message body (agent summary + diff stat) to understand what changed, and the summary didn't reflect the diff.

---

## Solution

### New Flow

1. **Worker** stages all changes: `git add -A`
2. **Worker** calls `generateCommitMessage(ctx)` — starts a **separate agent session**
3. **Temporary agent session**:
   - Gets the staged diff: `git diff --cached`
   - Prompts the default model to analyze it
   - Returns structured JSON: `{ subject, body }`
4. **Worker** commits with the generated message: `git commit -m "<message>"`
5. **Main agent session** is unaffected — context is clean, no tool calls logged for the temporary session

### Implementation

#### Worker Module: `commit-strategy.ts`

```typescript
export async function generateCommitMessage(
  ctx: WorkerContext,
  opts?: CommitMessageGeneratorOptions
): Promise<string>
```

- **Creates a one-shot `createLocalSession()`** with the staged diff
- **Uses `DEFAULT_MODEL`** (configurable, typically `gpt-4o`)
- **Runs with `maxFollowUps: 0`** — strictly one-shot
- **Parses JSON response** → `"subject\n\nbody"`
- **Falls back gracefully** if generation fails (timeout, model error) → legacy message

#### Git Handoff: Updated Commit Points

Two places invoke `generateCommitMessage`:

1. **Multi-repo jobs** (`pushManifestRepos`, line ~379):
   - Each repo gets its own generated message
   
2. **Single-repo jobs** (`pushBranchIfChanged`, line ~451):
   - Main repo's changes committed with generated message

#### Agent Tool: `git_commit`

New optional tool available to agents:

```typescript
gitCommitTool: {
  name: "git_commit",
  description: "Stage all changes and create a git commit with the provided message",
  parameters: {
    message: string,    // Required: commit message
    flags?: string,     // Optional: git flags (e.g., "--no-verify")
  },
  execute: async (args, ctx) => { /* stages, commits, returns SHA */ }
}
```

**Use cases:**
- Sandbox agent can call `git_commit` to checkpoint work mid-session (optional, not mandated)
- TUI `/commit` already uses similar logic in `git-commit.ts` (independent)

---

## Message Generation Prompt

The temporary session asks the model:

```
You are an expert software engineer. Analyze the following git diff and write 
a concise, clear commit message.

Rules:
- Output MUST be valid JSON with keys: subject, body
- subject: one-line summary (<=72 chars)
- body: additional context if needed (<=200 chars total)
- Do NOT include code fences, markdown, or commentary
- Focus on WHAT changed and WHY, not implementation details

DIFF:
<staged diff here>
```

The response is expected:
```json
{
  "subject": "Fix auth validation in API response handler",
  "body": "Improved error messages and added retry logic for transient failures."
}
```

---

## Fallback Behavior

If message generation **fails** (timeout, model unavailable, parse error):

1. Worker logs: `commit-strategy: generation failed (...), using fallback`
2. Falls back to **legacy message builder** (`buildLegacyCommitMessage`):
   - Uses job prompt title
   - Uses agent's last summary (if available)
   - Includes `[orchestra:job-123]` prefix
   - Appends diff stat

This ensures commits always succeed, even if the generator is broken.

---

## Performance & Cost

- **One-shot session:** ~2–5 seconds typical, 30s timeout
- **Model inference:** One-shot with the default model (e.g., `gpt-4o`)
- **Token cost:** ~100–500 tokens per diff (low compared to main session)
- **Parallelization:** Multi-repo jobs generate messages in sequence (each repo gets one)

**Decision:** Worth the small latency/cost tradeoff for better commit quality and main-session cleanliness.

---

## Configuration

### Environment Variables

- **`DEFAULT_MODEL`** (optional):
  - Model used for message generation (defaults to `process.env.DEFAULT_MODEL`)
  - Typically set by worker bootstrap or Foundry config
  - Examples: `gpt-4o`, `claude-3-5-sonnet`, `azure-gpt-4o` (Foundry deployment name)

- **`ORCHESTRA_SKIP_COMMIT_GEN`** (optional, future):
  - Set to `1` to disable AI generation, always use fallback
  - Currently not implemented; add if needed for cost control

### Call Site Options

```typescript
const message = await generateCommitMessage(ctx, {
  model: "gpt-4o",           // Override default
  cwd: "/custom/path",       // Override repoDir
  timeoutMs: 60_000,         // Extend timeout
});
```

---

## Testing

### Unit Tests: `git-commit.test.ts`

Tests the `gitCommitTool` itself:

```bash
bun test src/Orchestra.Agent/src/tools/git-commit.test.ts
```

✅ Commits staged changes  
✅ Handles multi-line messages  
✅ Safely escapes special characters  
✅ Returns error when not in repo / no changes  

### Integration Tests

Worker commits are tested implicitly in:
- `tests/Orchestra.Shared.Tests/` (integration test suite)
- Local agent TUI sessions (manual)

To test in a sandbox:
```bash
# Simulate a quick job, review handoff.json commit message
orca agent run --autonomous --max-turns 2 --prompt "create a test file"
```

---

## Migration & Rollout

### Sandbox-Only (Safe)

The new strategy is **sandbox-only** — worker commits automatically use it.

- No changes to TUI `/commit` (independent logic in `git-commit.ts`)
- No changes to external tooling (only affects worker)
- Fallback ensures backward compatibility

### Disable if Needed

If the generator causes issues:

1. **Temporary:** Set `ORCHESTRA_SKIP_COMMIT_GEN=1` (not yet implemented; add if needed)
2. **Permanent:** Revert `commit-strategy.ts` and restore simple `buildCommitMessage()`

---

## Example

### Before (Legacy)

```
commit 7f3a8c2
Author: Orchestra Worker <worker@localhost>

    [orchestra:job-abc123] Implement feature X

    This is the agent's summary of work. It may be generic or cut off if 
    the summary was too long or the agent didn't produce a clear explanation.

    src/api.ts  |  42 +++++++++
    src/handlers.ts  |  8 ++
    tests/api.test.ts  |  15 +++
```

### After (AI-Generated)

```
commit 7f3a8c2
Author: Orchestra Worker <worker@localhost>

    [orchestra] Add request validation middleware to API handler

    Validates incoming requests against schema, returns 400 for invalid input.
    Improves security and error messaging.

    src/api.ts  |  42 +++++++++
    src/handlers.ts  |  8 ++
    tests/api.test.ts  |  15 +++
```

Much clearer! A reviewer can understand the change from the subject alone.

---

## Future Improvements

1. **Batch generation:** Generate multiple commit messages in parallel for multi-repo jobs
2. **Customizable prompt:** Allow per-repo overrides via `.orchestra/commit-prompt.md`
3. **Cost control:** Add `ORCHESTRA_SKIP_COMMIT_GEN` flag for high-volume scenarios
4. **Structured metadata:** Embed conventional commit types (feat, fix, refactor) if desired
5. **Agent integration:** Agents can now call `/git_commit` to checkpoint work mid-session
   - Opens door to "atomic commits as the agent works" strategy
   - Requires careful handling to avoid conflicting with worker's final commit

---

## References

- `src/Orchestra.Worker/src/commit-strategy.ts` — Generator logic
- `src/Orchestra.Worker/src/git-handoff.ts` — Integration points (`buildCommitMessage`, call sites)
- `src/Orchestra.Agent/src/tools/git-commit.ts` — Optional agent tool (new)
- `src/Orchestra.Cli/src/lib/git-commit.ts` — TUI independent logic (unchanged)
