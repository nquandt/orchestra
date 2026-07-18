# Docker in Sandboxes

> Agents can run `docker` and `docker compose` inside sandbox sessions — cloud (ACA Sandbox microVMs) and local (Docker workers). Validated by [spike S-08](spikes/s08-docker-in-sandbox.md); this document is the feature contract.

## Why

1. **Full validation in the pre-push gate.** The pipeline's `docker` capability used to be CI-only (`ORCHESTRA_SKIP_DOCKER=1` in sandboxes), so sandboxed agents validated *less* than CI — Testcontainers SQL tests silently skipped. With Docker in the worker, the sandbox runs the same `validate` workflow as CI.
2. **Agents can work on containerized projects.** Building images, running compose stacks, and integration-testing against real services becomes possible inside a job.

## How it works

| Environment | Mechanism |
|-------------|-----------|
| **Cloud (ACA Sandbox)** | Disk images are OCI images converted into the microVM rootfs — the workload IS the VM, running as root on a real kernel (6.12+, overlayfs, cgroup v2). `dockerd` runs directly; no privileged mode exists or is needed. |
| **Local (DockerSandboxService)** | Worker containers start with `--privileged` (classic dind). Local workers run the user's own code, so the isolation trade-off is acceptable. |

Components:

- **Worker image** ([`src/Orchestra.Worker/Dockerfile`](../src/Orchestra.Worker/Dockerfile)): installs `docker-ce`, `docker-ce-cli`, `containerd.io`, `docker-compose-plugin` from the Docker apt repo.
- **Entrypoint** ([`entrypoint.sh`](../src/Orchestra.Worker/entrypoint.sh)): starts `dockerd` if present and not running, waits up to 30 s for readiness, then execs the worker. **Non-fatal** — an agent session must not die because docker is unavailable; the pipeline runner reports a missing `docker` capability per-step instead.
- **Pipeline contract** ([`.orchestra/pipeline.yaml`](../.orchestra/pipeline.yaml)): the `sandbox` context now `provides: [bun, dotnet, docker]` with `ORCHESTRA_SKIP_DOCKER=0` — identical capability surface to `ci`.

## Constraints

- **Resource tier.** Docker-heavy jobs (SQL Server Testcontainers ≈ 2 GB) need the L tier (2 CPU / 4 GB). The M default is too small for the full validate workflow. Per-job tier selection is future work (see roadmap).
- **Egress.** Registry pulls ride sandbox egress. Worker sandboxes run `--egress-default Allow` today; if egress is ever tightened, allow-list `registry-1.docker.io`, `auth.docker.io`, `production.cloudflare.docker.com` + the ACR host, or pre-bake images and `docker load`.
- **Disk.** Image layers count against the sandbox disk (20 GB on XS–M, 40 GB on L). The docker packages add ~450 MB to the worker image.
- **Suspend/resume is docker-safe** (verified): running containers survive stop → resume with full memory state.

## Verification

- Spike probes: [s08](spikes/s08-docker-in-sandbox.md) — hello-world, Hub pull, compose, port binding, stop/resume.
- **Acceptance (2026-07-08, passed):** the worker image built from this repo ran the FULL `validate` workflow inside a live ACA sandbox (2 CPU / 4 GB): dotnet provisioned at bootstrap → restore → build → openapi-contract drift gate → test-ts → **Testcontainers SQL suite against the in-sandbox dockerd** (`mcr.microsoft.com/mssql/server` pulled and run in-VM, 74 tests, 34.5 s). Local privileged-dind path verified with the same image (`hello-world` + compose).
- Bugs found and fixed by the acceptance run (all pre-existing): pipeline capability gate ignored provisioned tools (checked parent PATH); step execution used `bash -lc`, whose login-shell `/etc/profile` clobbered the provisioned PATH; worker bootstrap and `orca pipeline provision` share `ORCHESTRA_SCRATCH_DIR/tools` via `resolveSandboxToolsDir()` (validate never installs — it only reads that PATH); worker image lacked libicu (dotnet aborts); `AuthEndpoints.Map` compile error masked by incremental builds; API OpenAPI design-time build skips Service Bus registration when `GetDocument.Insider` is loaded (worker env inherits `SERVICE_BUS_CONNECTION`).

## Security notes

- Cloud: unchanged trust model — the agent was already root inside its microVM; dockerd adds no new boundary crossing. Egress policy remains the containment mechanism.
- Local: `--privileged` grants the worker container root-equivalent on the developer machine's Docker VM. This is the standard dind trade-off; local workers execute the developer's own repos. Do not reuse the local mode for untrusted multi-tenant work.

---

## Planned: ACR remote builds (platform shim)

Local `docker build` during pre-push validate is slow and disk-heavy on default M-tier sandboxes (see job `ca5e911ec5aa` — ~11 min shutdown validate, mostly `docker-api`).

**Direction:** Orchestra intercepts `docker build` in sandboxes and routes smoke builds to **`az acr build --no-push`** (**verify** intent). Steps that need a runnable image for Testcontainers or `docker run` use **produce** (ephemeral push → pull → retag locally). Consumer pipeline YAML stays unchanged.

Full design: [sandbox-validation-architecture.md](sandbox-validation-architecture.md).

---

## Related

- [sandbox-validation-architecture.md](sandbox-validation-architecture.md) — push-before-validate, ACR verify/produce, sizing, observability
- [spikes/s08-docker-in-sandbox.md](spikes/s08-docker-in-sandbox.md) — original spike
- [pipeline-contract.md](pipeline-contract.md) — declaring `docker` capability in `.orchestra/pipeline.yaml`
