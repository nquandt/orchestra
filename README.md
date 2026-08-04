# Orchestra

Cloud-hosted orchestration platform for agentic coding workloads. Orchestra runs [`@orchestra/agent`](src/Orchestra.Agent/) in isolated sandboxes (Docker locally, Azure Container Apps in production), streams job events through Azure Service Bus, and exposes a React dashboard for launching and observing agents.

## What's in this repo

| Area | Path | Description |
|------|------|-------------|
| Platform | `src/Orchestra.Api`, `Processor`, `Shared`, `Web` | REST API, event processor, SQL migrations, SPA |
| Agent | `src/Orchestra.Agent` | Coding agent SDK/CLI (Azure AI Foundry provider) |
| Worker | `src/Orchestra.Worker` | Sandbox worker image |
| CLI | `src/Orchestra.Cli` | `orca` — jobs, tasks, git, pipeline commands |
| Pipeline | `src/Orchestra.Pipeline` | [`@orchestra/pipeline`](https://jsr.io/@orchestra/pipeline) on JSR — portable `.orchestra/pipeline.yaml` runner |
| Specs | `spec/` | Architecture, ADRs, spikes |
| Deploy | `deploy.sh`, `infra/` | Azure deployment (requires your own subscription) |

## Quick start (local)

**Prerequisites:** .NET 10 SDK, [Bun](https://bun.sh), Docker Desktop

**Supported development platforms: Windows and Linux.** Both are first-class — the test suite is
expected to be green on either from a clean checkout, so a test that fails only on one is a bug, not
an accepted cost. Shell scripts assume a POSIX shell; on Windows use Git Bash (shipped with Git for
Windows) or WSL. CI runs Linux.

```bash
bun install
cp .env.example .env          # Foundry credentials for local agent runs
./setup.sh
./dev.sh                      # docker compose — API on :5013
```

Open http://localhost:5013

```bash
./orca task list              # CLI defaults to http://localhost:5013
dotnet test tests/Orchestra.Shared.Tests/Orchestra.Shared.Tests.csproj
./scripts/validate.sh         # build + test via .orchestra/pipeline.yaml
```

## Self-hosted cloud deploy

Cloud deployment targets **your** Azure subscription — not a shared hosted instance.

```bash
cp deploy.env.example deploy.local.env   # gitignored — fill in your values
az login
./deploy.sh --infra                      # first-time: unified Bicep
./deploy.sh --api                        # typical iteration after API/Web changes
```

See [`spec/infra.md`](spec/infra.md) and [`AGENTS.md`](AGENTS.md) for topology and deploy flags.

## Public packages

- **[@orchestra/pipeline](https://jsr.io/@orchestra/pipeline)** — MIT, published to JSR from `src/Orchestra.Pipeline/`. Consumed in CI via `bunx @jsr/orchestra__pipeline`.

Pipeline contract: [`.orchestra/pipeline.yaml`](.orchestra/pipeline.yaml). Design: [`spec/spikes/s07-agent-pre-push-validation.md`](spec/spikes/s07-agent-pre-push-validation.md).

## Documentation

- [`AGENTS.md`](AGENTS.md) — agent/ contributor guide (conventions, local dev, migrations)
- [`spec/README.md`](spec/README.md) — architecture document map
- [`spec/TODO-public-ification.md`](spec/TODO-public-ification.md) — checklist before flipping the repo public + first JSR publish

## License

MIT — see [LICENSE](LICENSE).
