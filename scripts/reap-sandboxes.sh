#!/usr/bin/env bash
#
# Remove local worker sandboxes and, when asked, reset the Service Bus emulator.
#
#   bash scripts/reap-sandboxes.sh            # remove exited sandboxes only (safe)
#   bash scripts/reap-sandboxes.sh --all      # remove RUNNING ones too — ends live sessions
#   bash scripts/reap-sandboxes.sh --all --reset-bus
#
# WHY THIS EXISTS. A local sandbox holds two scarce resources, and exhausting either produces a
# symptom that names neither:
#
#   - a published host port. `DockerSandboxService` now reaps exited containers and probes for a
#     free port, so this is largely handled — but only for containers it knows to reap.
#   - a Service Bus emulator connection. The emulator has a namespace connection quota, and a
#     *running* sandbox holds one for as long as it lives. Nothing reaps those, because a running
#     sandbox is a live session and the API must not kill it.
#
# Past the quota, `POST /api/sessions/{id}/fs/request` fails with `ConnectionsQuotaExceeded for
# namespace sbemulatorns`, and the browser reports "The sandbox did not answer in time. It may have
# shut down, or the event stream may have dropped." That message is true and useless: nothing has
# shut down and no stream has dropped. Diagnosing it from the UI alone cost real time — twice.
#
# Verification runs are the main source of leaked *running* sandboxes: each provisions sessions,
# and any run that fails partway leaves its sessions live. Run this after a failed one.
set -uo pipefail

# Docker's `name=` filter is a regex against the FULL container name, which begins with "/", so the
# correctly-anchored filter is `^/orchestra-worker-`. Under Git Bash that leading slash triggers
# MSYS path conversion: the argument arrives at docker as a Windows path, matches nothing, and the
# script cheerfully reports "no matching containers" and "0 remaining" while sandboxes pile up.
# A cleanup tool that lies about having cleaned up is worse than one that fails, so: no conversion.
export MSYS_NO_PATHCONV=1

ALL=0
RESET_BUS=0
for arg in "$@"; do
  case "$arg" in
    --all) ALL=1 ;;
    --reset-bus) RESET_BUS=1 ;;
    *) echo "usage: $0 [--all] [--reset-bus]" >&2; exit 2 ;;
  esac
done

if ! command -v docker >/dev/null 2>&1; then
  echo "docker is required (start Docker Desktop)" >&2
  exit 2
fi

filters=(--filter "name=^/orchestra-worker-")
if [ "$ALL" -eq 0 ]; then
  filters+=(--filter status=exited --filter status=created --filter status=dead)
fi

ids=$(docker ps -a -q "${filters[@]}")
count=$(printf '%s\n' "$ids" | grep -c . || true)

if [ "$count" -eq 0 ]; then
  echo "No matching sandbox containers."
else
  running=$(docker ps -q --filter "name=^/orchestra-worker-" | grep -c . || true)
  if [ "$ALL" -eq 1 ] && [ "$running" -gt 0 ]; then
    echo "Removing $count sandbox container(s), including $running RUNNING — any live session ends."
  else
    echo "Removing $count stopped sandbox container(s)."
  fi
  # shellcheck disable=SC2086
  docker rm -f -v $ids >/dev/null
  echo "Removed $count."
fi

if [ "$RESET_BUS" -eq 1 ]; then
  # Removing the containers frees the connections, but the emulator does not always release its
  # quota promptly. A restart is the reliable reset.
  echo "Restarting the Service Bus emulator to clear its connection quota…"
  docker compose restart servicebus-emulator >/dev/null 2>&1 \
    && echo "Emulator restarted. Give it ~20s before provisioning again." \
    || echo "Could not restart servicebus-emulator — is the compose stack up?" >&2
fi

echo
echo "Remaining sandboxes: $(docker ps -a -q --filter "name=^/orchestra-worker-" | grep -c . || true)"
