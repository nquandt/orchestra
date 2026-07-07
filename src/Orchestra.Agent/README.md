# @orchestra/agent

A minimal coding-agent SDK built directly on Azure AI Foundry. This package is the
**inner loop only** — `createSession`, tools, and the Foundry provider. Multi-turn session
policy lives in `@orchestra/harness`; UI-agnostic clients use `@orchestra/agent-client`.

| Package | Role |
|---------|------|
| `@orchestra/agent` | Core SDK (this package) |
| `@orchestra/harness` | `AgentHarness`, modes, deliverables — see `spec/agent-harness.md` |
| `@orchestra/agent-client` | `createLocalSession` / `createRemoteSession` — see `spec/agent-clients.md` |

Replaces `@earendil-works/pi-coding-agent` + `@nquandt/pi-azure-foundry` for orchestra's
worker and CLI. Built to detect real HTTP 429s (with `Retry-After`) instead of
string-matching error messages.

## Configuration

Same config file shape as `@nquandt/pi-azure-foundry`, resolved from orca's own
config home (not pi's `~/.pi`):

1. `<cwd>/azure-foundry.config.json` — project-local
2. `~/.orca/azure-foundry.config.json` — global fallback

```json
{
  "resourceId": "my-resource-eastus2",
  "projectId": "my-project-eastus2",
  "auth": { "type": "azure-identity" }
}
```

or with an API key:

```json
{
  "resourceId": "my-resource-eastus2",
  "projectId": "my-project-eastus2",
  "auth": { "type": "api-key", "apiKey": "..." }
}
```

Environment variables (`FOUNDRY_RESOURCE_ID`, `FOUNDRY_PROJECT_ID`,
`FOUNDRY_AUTH_TYPE`, `FOUNDRY_API_KEY`) are used in worker sandboxes (when `JOB_ID` is set).
For local `orca agent`, `~/.orca/azure-foundry.config.json` from `orca agent login` wins over
repo `.env` values.

## CLI usage

For interactive local sessions, use **`orca agent`** (TUI) from the repo root. For headless runs:

```bash
orca agent run --prompt "list the files in this repo" [--json-events]
```

The standalone agent CLI (`bun run src/cli.ts`) remains for SDK development:

```bash
bun run src/cli.ts run --prompt "list the files in this repo" [--json-events]
```

Exit codes: `0` clean stop, `2` needs-human (`[[[ORCHESTRA:NEEDS_HUMAN]]]`
token present in the prompt), `1` error, `3` rate-limit.

## SDK usage

```ts
import { createSession, resolveModel } from "@orchestra/agent";

const { client, model } = await resolveModel();
const session = createSession({ cwd: process.cwd(), model, client });
session.subscribe((event) => console.log(event));
await session.prompt("hello");
```
