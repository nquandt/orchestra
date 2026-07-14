# Agent Clients — `@orchestra/agent-client`

> UI-agnostic session API for local and remote agent experiences. TUI, Tauri, and future web clients import this package — not `@orchestra/harness` directly.

## Package

| Field | Value |
|-------|-------|
| Path | `src/Orchestra.AgentClient/` |
| Name | `@orchestra/agent-client` |
| Depends on | `@orchestra/harness` (local only), `@orchestra/agent` (types) |

### Exports

```json
".": "./src/index.ts",
"./remote": "./src/remote/index.ts"
```

- **Main export** — `createLocalSession`, event-reducer, transcript types
- **`/remote` subpath** — `createRemoteSession` only (no `@orchestra/harness` import chain — required for Tauri mobile bundles)

## `AgentSessionClient`

```typescript
interface AgentSessionClient {
  readonly mode: "local" | "remote";
  readonly status: HarnessStatus;
  subscribe(handler: (event: HarnessEvent) => void): () => void;
  getTranscript(): TranscriptState;
  submitFollowUp(text: string): Promise<void>;
  abort(): Promise<void>;
  dispose(): void;
}
```

`RunnableSession` (local only) adds `start()` and `run()` for harness lifecycle.

## Local session

`createLocalSession(opts)` wraps `AgentHarness` with:

- `InProcessHarnessSink` — events to subscribers + optional `onEvent` callback
- `QueueFollowUpSource` — `submitFollowUp()` enqueues user text
- `event-reducer` — builds `TranscriptState` for UI rendering

Used by:

- `orca agent tui` (interactive, default `mode: interactive`)
- `orca agent run` (headless, optional `--autonomous`, `--json-events`)

## Remote session

`createRemoteSession()` in `src/remote/remote-session.ts` runs the session on a cloud sandbox (`orca agent tui --remote`). The TUI shell is unchanged — only the session factory swaps.

### Flow

Sessions are not jobs — they have their own API surface (see [openspecs/remote-sessions.md](openspecs/remote-sessions.md)):

1. `POST /api/sessions` → `sessionId`
2. `GET /api/sessions/{id}/events` (SSE, `?since=` reconnect) → mapped to `HarnessEvent` → event-reducer; lifecycle events (`git.branch-pushed`, `session.remote-sync`, `pr.created`, …) become log lines
3. `POST /api/sessions/{id}/follow-up` on `submitFollowUp()`
4. `DELETE /api/sessions/{id}` on `abort()` — ends the session (worker pushes and exits)
5. `POST /api/sessions/{id}/pr` via `createPullRequest()` (the TUI `/pr` command)

Auth: `token` accepts a static string or an async resolver (CLI passes `resolveToken`).

Full design — interactive harness mode on the sandbox, per-turn commit/fetch git protocol, `/pr` command — in [openspecs/remote-sessions.md](openspecs/remote-sessions.md).

## Event reducer

`event-reducer.ts` converts `HarnessEvent` stream into `TranscriptState`:

- Accumulate `message_update` deltas into streaming assistant bubble
- Tool blocks on `tool_execution_start/end`
- Strip `[[[ORCHESTRA:NEEDS_HUMAN]]]` from display; set `needs_human` status
- System lines for `turn_start/end`, rate-limit retries

**Follow-up:** Orchestra.Web `JobView` should migrate to this reducer instead of maintaining parallel `assembleMessages` logic.

## Client roadmap

| Client | Session | Status |
|--------|---------|--------|
| CLI TUI | `LocalSession` | v1 shipped |
| `orca agent run` | `LocalSession` | v1 shipped |
| `orca agent tui --remote` | `RemoteSession` | v1 shipped |
| Tauri desktop | `LocalSession` or `RemoteSession` | future |
| Tauri mobile | `RemoteSession` only (`/remote` import) | future |
| Web SPA | shared reducer (optional migration) | follow-up |

## Tauri guardrails (fixed in v1)

1. UI shells import **`@orchestra/agent-client`** only
2. agent-client has **zero UI framework deps**
3. Mobile uses **`@orchestra/agent-client/remote`** — never pulls harness or Foundry

## Testing

```bash
cd src/Orchestra.AgentClient && bun test
```

## Related docs

- [agent-harness.md](agent-harness.md) — runtime under `LocalSession`
- [agent-tui.md](agent-tui.md) — first consumer (CLI TUI)
- [cli.md](cli.md) — `orca agent` commands
