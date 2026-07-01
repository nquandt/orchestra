# @orchestra/agent

A minimal coding-agent SDK + CLI built directly on Azure AI Foundry, replacing
`@earendil-works/pi-coding-agent` + `@nquandt/pi-azure-foundry` for orchestra's
worker and CLI. Built to detect real HTTP 429s (with `Retry-After`) instead of
string-matching error messages, and to keep the tool-calling loop small and
purpose-built for orca's usage (bash + file tools, headless/autonomous jobs).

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
`FOUNDRY_AUTH_TYPE`, `FOUNDRY_API_KEY`) override the file when present — used
by the worker container, which runs without a config file on disk.

## CLI usage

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
