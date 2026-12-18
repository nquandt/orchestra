# Orchestra

Orchestra v5 plans and tracks work for projects, and runs agent sessions through Sand's public HTTP API.

## Layout

| Path | Contents |
|---|---|
| `services/orchestra-control` | The control service (API, store, lead and child sessions). |
| `apps/orchestra-web` | The web app, served by the service under `/app/`. |
| `packages/orchestra-contract` | The zod schemas and types of the API. |
| `packages/client-core`, `packages/ui-session` | The session client and UI. Copied from Sand; Orchestra owns these copies. |
| `packages/entra`, `packages/handoff`, `packages/repo-key` | Entra token checks, the SQLite writer handoff, and repository keys. Copied from Sand. |
| `images/orchestra` | The service image. |
| `scripts/deploy-orchestra.ts` | The deploy to Azure Container Apps. |

Orchestra does not import Sand code. It calls Sand only through Sand's HTTP API.

The offline agent intent channel (`orchestra-intent`) was removed; the agent tools over MCP replace it. Its tables
were exported to the archive and dropped in 5.1.0 (`docs/architecture.md`, "Dropped tables and the archive").

The plan for Orchestra 6 is `docs/design/orchestra-6.md`.

## Develop

```sh
bun install
bun run typecheck
bun test
cd apps/orchestra-web && bun run build
```

To run it locally, see `docs/architecture.md`, "Run it locally". To deploy it and dispatch a first work item, see
[docs/guide.md](docs/guide.md).

## Compatibility

| Orchestra | Orchestra API | Sand | Sand API | Agent Plane |
|---|---|---|---|---|
| 5.0.x | 1 | 0.18.0 or later | 1 | not used |
| 5.1.x | 1 | 0.18.0 or later | 1 | not used |
| 5.2.x | 1 | 0.18.0 or later | 1 | not used |
| 5.3.x | 1 | 0.18.0 or later | 1 | not used |
| 5.4.x | 1 | 0.18.0 or later | 1 | not used |
| 5.5.x | 1 | 0.32.0 or later | 1 | not used |
| 5.6.x | 1 | 0.32.0 or later | 1 | not used |
| 5.7.x | 1 | 0.32.0 or later | 1 | not used |
| 5.8.x | 1 | 0.32.0 or later | 1 | not used |
| 5.9.x | 1 | 0.32.0 or later | 1 | not used |
| 5.10.x | 1 | 0.32.0 or later | 1 | not used |
| 5.11.x | 1 | 0.32.0 or later | 1 | not used |
| 5.12.x | 1 | 0.32.0 or later | 1 | not used |
| 5.13.x | 1 | 0.32.0 or later | 1 | not used |
| 5.14.x | 1 | 0.32.0 or later | 1 | not used |
| 5.15.x | 1 | 0.32.0 or later | 1 | not used |
| 5.16.x | 1 | 0.32.0 or later | 1 | not used |
| 5.17.x | 1 | 0.32.0 or later | 1 | not used |
| 5.18.x | 1 | 0.32.0 or later | 1 | not used |
| 5.19.x | 1 | 0.32.0 or later | 1 | not used |
| 5.20.x | 1 | 0.32.0 or later | 1 | not used |
| 5.21.x | 1 | 0.32.0 or later | 1 | 0.17.0 or later (optional) |

Orchestra 5.5.0 to 5.21.0 need Sand 0.32.0 or later: each session that Orchestra makes sends a session policy (S7) with
`policy.repositories`, and Sand 0.31.0 and older refuse that field. Orchestra also sends `questions: { route: "human" }`
(Sand 0.33.0); older Sand ignores it. It reads the event feed with `include=requests` (Sand 0.33.0) to show when an
agent waits for an answer; Sand 0.32.0 ignores the parameter, and then Orchestra shows no open requests. A dispatch try
and a delegated child send `limits.timeoutSeconds` (Sand 0.23.0).
From 5.6.0, Orchestra reads `include=pull_requests` and `session.pullRequests` (Sand 0.36.0) to show the pull requests of a session; an older Sand gives none, and then Orchestra shows the branch search links.

Orchestra calls Sand's public HTTP API only (sessions, session items, prompts, events, repositories) with its managed
identity and the person's delegated token, and Sand's service relay calls Orchestra's `/sand-relay/mcp`. From 5.21.0,
when `ORCHESTRA_AGENTPLANE_URL` is set, it also reads the team agents of a project from Agent Plane 0.17.0 or later
(`GET /v1/services/orchestra/projects/{key}/agents`, feature `orchestra.projects`) with its managed identity. From 5.1.0 it also sends `GET /healthz` (no auth) to Sand at start and while people use it,
so that Sand is awake (`docs/architecture.md`, "Wake pings and reconcile"). `GET /v1/version` (no sign-in) gives the deployed version, the API version of Orchestra and what
it needs from Sand:

```json
{ "version": "5.21.1", "api": 1, "requires": { "sand": { "version": ">=0.32.0", "api": 1 } } }
```

A breaking change of Sand's API follows platform `docs/releases.md` (ADR 0008): Sand's release notes name the break, and
Orchestra has an open pull request for it.

## Release and deploy

Orchestra deploys alone, into `rg-orchestra` (platform ADR 0008): the container app, the environment, the identity
`orchestra-id`, the storage account and the log workspace. Push a tag
`v<version>` (the version in the root `package.json`; add a CHANGELOG entry first): the workflow `release.yml` tests,
builds the image `ghcr.io/nquandt/orchestra-control:v<version>` on a GitHub-hosted runner (Docker buildx, never
`az acr build`), pushes it to the GitHub Container Registry (the workflow token; the package is public) and deploys it with
`scripts/deploy-orchestra.ts`. A manual run of the workflow (input `tag`) redeploys a tag; the environment `poc`
accepts tag refs only, so run it on the tag: `gh workflow run release.yml --ref v<version> -f tag=v<version>`. Every
job runs on a GitHub-hosted runner. The workflow signs in to Azure with OIDC as the Entra app `orchestra-deploy`
(federated credential for the environment `poc` of this repository; Contributor on `rg-orchestra` only).
The environment `poc` has the secrets `AZURE_CLIENT_ID`, `AZURE_TENANT_ID`, `AZURE_SUBSCRIPTION_ID` and
`ORCHESTRA_DEPLOY_PROFILE` (the deploy profile); every setting is a secret, so that the public run logs show no Azure
ID or name. With the sqliteless store (the profile field `store.url`), it also has the secret `ORCHESTRA_DB_TOKEN`
(the bearer token of the database); only the Deploy step gets it.

A person can deploy too (Owner of `rg-orchestra`; also checks the Entra registration and its redirect address):

```sh
bun scripts/deploy-orchestra.ts --config <profile.json> --dry-run
bun scripts/deploy-orchestra.ts --config <profile.json> --image-tag v<version>
```

The deploy uses the image `ghcr.io/nquandt/orchestra-control:<tag>` when it is in GHCR (the release workflow puts it
there) and builds nothing. For a tag that is not in GHCR (or with no `--image-tag`, the git short SHA), `--build
local` (the default) builds the image on your machine and pushes it: `docker login ghcr.io`, then `docker buildx build
--platform linux/amd64 --file images/orchestra/Dockerfile --tag ghcr.io/nquandt/orchestra-control:<tag>
--provenance=false --sbom=false --push .` in the repository root, as the release workflow builds it. Without Docker
buildx the deploy stops before it changes the container app and names the release workflow (`gh workflow run
release.yml --ref v<version> -f tag=v<version>`) or Docker. `--build none` never builds (the release workflow uses it:
its image is pushed before the deploy). The deploy never runs `az acr build` (an ACR Task, whose time is billed).

See `docs/architecture.md`.

### The platform dashboard (optional)

Orchestra can appear on the platform dashboard (platform ADR 0009, `dashboard/README.md` in nquandt/platform). Each
setting is optional; without them Orchestra runs and deploys as before.

- **Status.** The service starts an iroh endpoint (ALPN `platform/status/1`, `src/platform.ts`, the copied file
  `src/vendor/platform-status.ts`) when it has `PLATFORM_STATUS_KEY` (64 hexadecimal characters) and
  `PLATFORM_DASHBOARD_IDS` (the dashboard's endpoint IDs, separated by commas). It answers only those IDs, with the
  version, `requires` and two checks of local state (the database, the replica). It calls no other product, so it
  does not wake Sand, and it does not keep Orchestra from scaling to zero. Without the settings, or without the
  optional package `@number0/iroh`, it is off. It never stops the service.
- **Deploy.** `scripts/deploy-orchestra.ts` reads `PLATFORM_STATUS_KEY` and `PLATFORM_DASHBOARD_IDS` from its
  environment. With both, the key is a secret of the container app (never printed; `--dry-run` shows `<secret>`).
  With either missing, nothing changes; a bad value is a warning.
- **Release.** In the environment `poc`: the secrets `PLATFORM_STATUS_KEY`, `PLATFORM_DASHBOARD_IDS`,
  `PLATFORM_DASHBOARD_URL` and `PLATFORM_DASHBOARD_AUDIENCE`. With `PLATFORM_DASHBOARD_URL`,
  the workflow registers the deploy after it (the version, commit, run, address and links). That step cannot fail
  the release. The deploy app `orchestra-deploy` needs the app role `Platform.Register` on the dashboard's app.

## History

The v5 code came from the Sand repository. This public repository starts at its first public commit (5.2.1 is its
first release); the earlier history, with the v1, v3 and v4 code (the tags `orchestra-v*-final` that
`docs/design/orchestra-6.md` names), is in a private archive and not in this repository.
