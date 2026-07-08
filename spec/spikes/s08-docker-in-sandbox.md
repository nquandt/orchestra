# S-08: Docker inside ACA Sandboxes

**Date:** 2026-07-07
**Status:** ✅ Confirmed — full Docker Engine (dockerd + compose) runs inside an ACA Sandbox with no special privileges.
**Question:** Can agents run `docker` / `docker compose` from sandbox sessions, so the pipeline's `docker` capability stops being skipped in the pre-push gate (`ORCHESTRA_SKIP_DOCKER=1`)?

## Why this works (the key insight)

ACA Sandbox "disk images" are OCI images **converted into the microVM's root filesystem**. The workload runs *as the VM* — there is no host container runtime above it, so no `--privileged` gatekeeper exists. Inside the sandbox you are `root` on a real kernel:

```
Linux adc-sandbox 6.12.8+ #1 SMP x86_64
uid=0(root) gid=0(root)
overlay in /proc/filesystems: yes
/dev/net/tun: absent (irrelevant for rootful dockerd — veth/bridge, not tun)
```

## Experiment

Image: `FROM docker:dind` + `docker-cli-compose` + a pre-baked `hello-world.tar` (to decouple the first test from egress). Built for `linux/amd64`, pushed to ACR, converted to a disk image:

```bash
# ACR auth for disk create: AAD token via --expose-token
TOKEN=$(az acr login -n <acr> --expose-token --query accessToken -o tsv)
aca sandboxgroup disk create --image <acr>.azurecr.io/orchestra-spike-dind:latest \
  --name spike-dind --username 00000000-0000-0000-0000-000000000000 --token "$TOKEN"
# (--identity system returned 401 RegistryAuthFailed — MI pull path not working in preview; use token auth)

aca sandbox create --disk-id <disk-uuid> --cpu 2000m --memory 4096Mi --egress-default Allow --label name=spike-dind
# note: --disk-id, not --disk (--disk resolves public disk names like `ubuntu`)
```

## Results (all pass)

| Probe | Result |
|-------|--------|
| dockerd starts | Auto-started by image entrypoint at sandbox boot. Server 29.6.1, **overlayfs** storage driver, cgroup v2 |
| `docker load` + `docker run hello-world` | ✅ |
| `docker pull alpine:3.20` (Docker Hub over sandbox egress) | ✅ with `--egress-default Allow` (which `AcaSandboxService` already sets for worker sandboxes) |
| `docker compose up` | ✅ |
| Testcontainers-style port binding (`-p 6379:6379` redis, `redis-cli ping` from VM) | ✅ PONG |
| **stop → resume with running containers** | ✅ Full state survives: dockerd alive, redis container still "Up", uptime counter continuous — memory snapshot preserves the whole container runtime |

## Implications for Orchestra

1. **Worker image can ship Docker.** Add docker engine + compose plugin to `src/Orchestra.Worker/Dockerfile`, start `dockerd` from `entrypoint.sh` (or rely on an init that starts it). Debian base: `docker.io` + `docker-compose-plugin` packages.
2. **Pipeline gains real `docker` capability in sandboxes.** `.orchestra/pipeline.yaml` sandbox context can set `ORCHESTRA_SKIP_DOCKER=0` — Testcontainers SQL tests then run in the worker pre-push gate, closing the "sandbox gate runs fewer tests than CI" gap.
3. **Resource tier matters.** The spike used 2 CPU / 4 GB (L). SQL Server via Testcontainers wants ~2 GB itself; M (1 CPU / 2 GB) will not cut it for docker-heavy jobs. Consider a per-job tier knob on task/job (labels → `--cpu/--memory`).
4. **Suspend/resume is docker-safe.** Long-lived dev sandboxes with warm compose stacks are viable.
5. **Registry pulls burn sandbox egress** — fine under `--egress-default Allow`; if we ever tighten egress, allow-list `registry-1.docker.io`, `auth.docker.io`, `production.cloudflare.docker.com`, plus the ACR host, or pre-bake/`docker load` images.

## Local parity (DockerSandboxService)

Local sandboxes are plain Docker containers, not microVMs — dockerd inside needs one of:
- **Socket mount** (`-v /var/run/docker.sock:...`): simplest; breaks isolation and volume-path semantics (containers are siblings on the host).
- **Privileged dind** (`--privileged`): faithful; acceptable locally since the code is the user's own.
- **Rootless dind**: probed locally — needs `--security-opt seccomp=unconfined --security-opt apparmor=unconfined --device /dev/net/tun` (userns + mountns then work); most complex, least value locally.

Recommendation: `--privileged` dind for local worker sandboxes, matching cloud semantics most closely (worker owns its own daemon).

## Follow-ups

> Promoted to a feature — see [`spec/sandbox-docker.md`](../sandbox-docker.md) (2026-07-07).

- [x] Bake docker into `orchestra-worker` image + entrypoint dockerd start
- [x] Flip `ORCHESTRA_SKIP_DOCKER` in sandbox context; run the full validate workflow in a sandbox end-to-end
- [x] Local `DockerSandboxService`: `--privileged` + `VOLUME /var/lib/docker` (overlay-on-overlay is EINVAL locally; anonymous volume fixes it; `docker rm -f -v` on delete)
- [ ] Per-job resource tier selection (task label → sandbox cpu/memory) — roadmap
- [ ] Revisit `--identity system` for `disk create` when the MI pull path works (token auth is a manual step today)

## Artifacts

- Disk image `spike-dind` (label `name=spike-dind`) left in `orchestra-sandbox-group` for follow-up work; spike sandbox deleted.
- Spike image source: docker:dind + compose plugin + baked hello-world tarball (scratch build, not committed).
