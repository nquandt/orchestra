#!/usr/bin/env bash
#
# THE PARITY GATE for the ACP harness (spec/openspecs/acp-harness.md).
#
# The question this answers: does Orchestra's *client* half of the Agent Client Protocol produce the
# same session as running the agent in-process?
#
# It can be answered exactly, and only because phase 1 runs our own agent as the subprocess: the
# in-process path is the reference implementation, so feature parity is not a judgement call. The
# same scripted scenario driven through `createSession()` and through `orchestra-agent acp` must
# produce the same `HarnessEvent` stream, after normalizing — BY NAMED FIELD — only timestamps and
# tool-call ids. No external agent could give us that, which is the whole argument for the ordering.
#
#   bash scripts/verify-acp-parity.sh
#
# Needs no compose stack, no live model and no network: the parity suite drives both paths over
# `ScriptedProvider`, the subprocess included (`orchestra-agent acp --scripted-provider`). That is
# what makes it runnable in CI rather than a thing someone remembers to do.
#
# WHAT THIS CANNOT PROVE:
#   - Real timing. Scripted providers return instantly, so a race between a `session/update` and the
#     `session/prompt` reply that only opens under real model latency would not appear here. Drive a
#     real `orca-acp` session through ./dev.sh as well; the definition of done requires it.
#   - Anything about an agent that is not ours. That is phase 3 (opencode), and the point of leaving
#     this suite behind is that the binary arrives to tests that already exist.
set -uo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

pass=0; fail=0
ok() { echo "  PASS  $1"; pass=$((pass+1)); }
no() { echo "  FAIL  $1"; [ -n "${2:-}" ] && echo "$2"; fail=$((fail+1)); }

command -v bun >/dev/null || { echo "bun is required" >&2; exit 2; }

echo "== 1. NDJSON codec — framing, split frames, malformed input =="
# The failure this guards against works perfectly in every test until output crosses a pipe buffer,
# which in practice means it works in CI and fails on the first long tool result.
if OUT=$(cd src/Orchestra.Agent && bun test src/acp/codec.test.ts 2>&1); then
  ok "codec suite ($(echo "$OUT" | grep -oE '[0-9]+ pass' | head -1))"
else
  no "codec suite" "$OUT"
fi

echo ""
echo "== 2. Parity — in-process vs. orchestra-agent acp =="
# Covers: a plain reply, a tool call, a LARGE tool result (the pipe-buffer case), a multi-turn
# session, a turn hitting the step limit, an errored turn, and an aborted turn.
if OUT=$(cd src/Orchestra.Harness && bun test src/acp/parity.behavior.test.ts 2>&1); then
  ok "parity suite ($(echo "$OUT" | grep -oE '[0-9]+ pass' | head -1))"
else
  no "parity suite" "$OUT"
fi

echo ""
echo "== 3. Mode gating — the refusals, not the successes =="
# ADR-19: a control that never fires looks identical to a control that is working. These assert the
# absence of write/edit/git_commit, every metacharacter class the allowlist rejects, and a plan-mode
# session leaving the working tree byte-identical.
if OUT=$(cd src/Orchestra.Agent && bun test src/tools/modes.test.ts 2>&1); then
  ok "tool gating and allowlist ($(echo "$OUT" | grep -oE '[0-9]+ pass' | head -1))"
else
  no "tool gating and allowlist" "$OUT"
fi

if OUT=$(cd src/Orchestra.Harness && bun test src/scenarios/plan-mode.behavior.test.ts 2>&1); then
  ok "plan-mode behavior ($(echo "$OUT" | grep -oE '[0-9]+ pass' | head -1))"
else
  no "plan-mode behavior" "$OUT"
fi

echo ""
echo "== 4. The client-side drop trap =="
# `mapJobEventToHarnessEvent` ends in `default: return null`, so a new event type not added to its
# pass-through list is silently dropped AT THE CLIENT — persisted to SQL, replayed on attach, never
# rendered. No test of the emitting side catches it.
if OUT=$(cd src/Orchestra.AgentClient && bun test src/remote/remote-session.pass-through.test.ts 2>&1); then
  ok "every HarnessEvent type is mapped or explicitly exempted"
else
  no "event pass-through" "$OUT"
fi

echo ""
echo "== 5. stdout is the protocol channel =="
# Anything that writes to stdout in the agent path corrupts the frame stream, and the failure
# presents as a protocol bug rather than a logging bug. Asserted against a real subprocess: every
# stdout line from a scripted session must be a well-formed JSON-RPC frame.
FRAMES=$(bun run scripts/acp-stdout-probe.ts 2>/dev/null)
PROBE_STATUS=$?
if [ "$PROBE_STATUS" -ne 0 ]; then
  no "stdout probe ran" "probe exited $PROBE_STATUS"
else
  BAD=$(echo "$FRAMES" | grep -c '^NOT_A_FRAME' || true)
  TOTAL=$(echo "$FRAMES" | grep -c '^FRAME' || true)
  if [ "$BAD" -eq 0 ] && [ "${TOTAL:-0}" -gt 0 ]; then
    ok "stdout carried only well-formed frames ($TOTAL)"
  else
    no "stdout carried only well-formed frames" "$BAD non-frame lines out of $((TOTAL + BAD))"
  fi
fi

echo ""
echo "== RESULT: $pass passed, $fail failed =="
if [ "$fail" -ne 0 ]; then
  echo ""
  echo "Parity does not hold. That finding is worth more than working around it: say WHAT diverged."
  echo "In particular, if the divergence suggests multi-turn policy needs to move across the"
  echo "protocol boundary, that invalidates ADR-20 decision 2 and is the owner's call."
  exit 1
fi
