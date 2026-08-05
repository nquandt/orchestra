#!/usr/bin/env bash
#
# API-level checks for agent modes and harness selection (spec/openspecs/agent-modes.md,
# spec/openspecs/harness-selection.md), against the local compose stack.
#
# What this proves that unit tests cannot: the columns exist on a real migrated database, the
# endpoints validate what they claim to, an unknown mode is refused at creation while an unknown
# *harness* is deliberately accepted, and the authorization split on the mode endpoint is the same
# one follow-up uses. Every one of those crosses a boundary the unit tests mock away.
#
# Setup:
#   ./dev.sh
#   bash scripts/verify-agent-modes.sh
#
# WHAT THIS CANNOT PROVE:
#   - That the tool gating actually fires. That is `bun test` in Agent/Harness — in particular the
#     plan-mode scenario asserting the working tree is byte-identical — and it is asserted there
#     because it needs to inspect a workspace, not an HTTP response.
#   - That a mid-session switch reaches a running agent. That needs a live sandbox; reported SKIP.
set -uo pipefail

API="${API:-http://localhost:5013}"
OWNER=(-H "X-Local-Dev-Subject: local-owner")
MEMBER=(-H "X-Local-Dev-Subject: local-member")
JSON=(-H "Content-Type: application/json")
REPO_URL="git://git-fixture/fixture.git"

pass=0; fail=0; skip=0
ok()   { echo "  PASS  $1"; pass=$((pass+1)); }
no()   { echo "  FAIL  $1"; [ -n "${2:-}" ] && echo "        $2"; fail=$((fail+1)); }
skipm(){ echo "  SKIP  $1"; skip=$((skip+1)); }
jqr()  { jq -r "$1" 2>/dev/null; }

command -v jq >/dev/null || { echo "jq is required" >&2; exit 1; }

# Identity, not just reachability — another project holding :5013 would make every assertion below
# fail against software that never claimed to satisfy them.
SERVICE=$(curl -fsS "$API/api/health" 2>/dev/null | jqr '.service // empty')
if [ "$SERVICE" != "Orchestra.Api" ]; then
  echo "  WRONG SERVICE  $API/api/health identifies as '${SERVICE:-<unreachable>}', not Orchestra.Api." >&2
  echo "                 Is the stack up (./dev.sh), and is something else holding that port?" >&2
  exit 2
fi

new_session() { # new_session <json-extra>
  curl -s "${OWNER[@]}" "${JSON[@]}" \
    -d "$(jq -nc --arg url "$REPO_URL" --argjson extra "$1" \
      '{repoUrl:$url, branch:"main", prompt:"", title:"Mode check"} * $extra')" \
    "$API/api/sessions"
}

echo "== 1. GET /api/harnesses — what the picker is offered =="

HARNESSES=$(curl -s "${OWNER[@]}" "$API/api/harnesses")
if echo "$HARNESSES" | jq -e 'type == "array" and length > 0' >/dev/null 2>&1; then
  ok "harness list returned $(echo "$HARNESSES" | jqr 'length') entries"
else
  no "harness list returned entries" "$HARNESSES"
fi

echo "$HARNESSES" | jq -e '[.[] | select(.isDefault == true)] | length == 1' >/dev/null 2>&1 \
  && ok "exactly one harness is marked default" \
  || no "exactly one default harness" "$HARNESSES"

# NULL on a Jobs row means "this platform's default", resolved at the worker — deliberately not a
# frozen id, which is what let the default move from `orca` to `orca-acp` without a backfill.
#
# So this asserts the two halves AGREE rather than pinning a literal: the id the API advertises as
# default must be one the worker registry can actually run. If they drift, the picker marks an agent
# the sandbox will fail on, and the mismatch only shows up a job later.
# (The C#/TypeScript pair is checked directly by HarnessRegistryConformanceTests.)
DEFAULT_ID=$(echo "$HARNESSES" | jqr '[.[] | select(.isDefault)] | .[0].id')
[ -n "$DEFAULT_ID" ] && [ "$DEFAULT_ID" != "null" ] \
  && ok "a default harness is advertised ($DEFAULT_ID)" \
  || no "a default harness is advertised" "$HARNESSES"

# The in-process harness must stay on the list whatever the default is: it is the local TUI's
# default and the reference implementation the ACP parity gate diffs against.
echo "$HARNESSES" | jq -e '.[] | select(.id == "orca")' >/dev/null 2>&1 \
  && ok "the in-process harness is still offered" \
  || no "in-process harness still offered" "$HARNESSES"

echo ""
echo "== 2. Creating a session with a mode =="

PLAN=$(new_session '{"agentMode":"plan"}')
PSID=$(echo "$PLAN" | jqr '.id')
if [ -n "$PSID" ] && [ "$PSID" != "null" ]; then
  ok "plan-mode session created ($PSID)"
  [ "$(echo "$PLAN" | jqr '.agentMode')" = "plan" ] \
    && ok "the response reports the mode it was created with" \
    || no "response reports agentMode" "$PLAN"
  # Round-tripped through SQL, not just echoed from the request body.
  [ "$(curl -s "${OWNER[@]}" "$API/api/sessions/$PSID" | jqr '.agentMode')" = "plan" ] \
    && ok "the mode round-trips through the database" \
    || no "mode round-trips" "$(curl -s "${OWNER[@]}" "$API/api/sessions/$PSID")"
else
  no "plan-mode session created" "$PLAN"
fi

DEFAULT=$(new_session '{}')
DSID=$(echo "$DEFAULT" | jqr '.id')
if [ -n "$DSID" ] && [ "$DSID" != "null" ]; then
  # The assertion that proves migration 003 broke nothing: a caller that says nothing gets NULL,
  # not a defaulted 'agent', so "asked for agent" stays distinguishable from "said nothing".
  MODE=$(curl -s "${OWNER[@]}" "$API/api/sessions/$DSID" | jqr '.agentMode')
  { [ "$MODE" = "null" ] || [ -z "$MODE" ]; } \
    && ok "a session created without a mode stores NULL, not a default" \
    || no "absent mode stores NULL" "got '$MODE'"
  HARN=$(curl -s "${OWNER[@]}" "$API/api/sessions/$DSID" | jqr '.harness')
  { [ "$HARN" = "null" ] || [ -z "$HARN" ]; } \
    && ok "a session created without a harness stores NULL" \
    || no "absent harness stores NULL" "got '$HARN'"
else
  no "default session created" "$DEFAULT"
fi

echo ""
echo "== 3. Validation is asymmetric, deliberately =="

# Mode is a closed set with the same meaning in every deployment → the API rejects it.
BAD_MODE=$(curl -s -o /dev/null -w '%{http_code}' "${OWNER[@]}" "${JSON[@]}" \
  -d "{\"repoUrl\":\"$REPO_URL\",\"branch\":\"main\",\"prompt\":\"\",\"agentMode\":\"architect\"}" \
  "$API/api/sessions")
[ "$BAD_MODE" = "400" ] \
  && ok "an unknown agent mode is refused with 400" \
  || no "unknown mode refused" "got $BAD_MODE"

# Harness is open: the API does not choose the worker image and cannot know what it has installed,
# so it stores what it is given and the worker fails the job with the id named. Accepting this is
# the correct behavior, not a gap — the same posture as Model.
UNKNOWN=$(new_session '{"harness":"not-a-real-agent"}')
USID=$(echo "$UNKNOWN" | jqr '.id')
if [ -n "$USID" ] && [ "$USID" != "null" ]; then
  ok "an unknown harness is ACCEPTED at the API (the worker is what fails it)"
  [ "$(curl -s "${OWNER[@]}" "$API/api/sessions/$USID" | jqr '.harness')" = "not-a-real-agent" ] \
    && ok "the unknown harness is stored verbatim" \
    || no "unknown harness stored verbatim" "$(curl -s "${OWNER[@]}" "$API/api/sessions/$USID")"
  curl -s -o /dev/null "${OWNER[@]}" -X DELETE "$API/api/sessions/$USID"
else
  no "unknown harness accepted" "$UNKNOWN"
fi

echo ""
echo "== 4. POST /api/sessions/{id}/mode =="

if [ -n "${PSID:-}" ] && [ "$PSID" != "null" ]; then
  BAD=$(curl -s -o /dev/null -w '%{http_code}' "${OWNER[@]}" "${JSON[@]}" \
    -d '{"mode":"architect"}' "$API/api/sessions/$PSID/mode")
  [ "$BAD" = "400" ] \
    && ok "an unknown mode is refused with 400 on the switch endpoint too" \
    || no "switch endpoint refuses unknown mode" "got $BAD"

  # A non-member gets 404, not 403: sessions are private by default, so "not yours" and "no such
  # session" are deliberately indistinguishable. Same rule the follow-up endpoint uses.
  MEMBER_CODE=$(curl -s -o /dev/null -w '%{http_code}' "${MEMBER[@]}" "${JSON[@]}" \
    -d '{"mode":"plan"}' "$API/api/sessions/$PSID/mode")
  [ "$MEMBER_CODE" = "404" ] \
    && ok "a non-member gets 404 from the mode endpoint" \
    || no "non-member gets 404" "got $MEMBER_CODE"

  # The owner's switch is accepted by the API; whether the sandbox applies it needs a live worker.
  OWNER_CODE=$(curl -s -o /dev/null -w '%{http_code}' "${OWNER[@]}" "${JSON[@]}" \
    -d '{"mode":"agent"}' "$API/api/sessions/$PSID/mode")
  case "$OWNER_CODE" in
    200|202) ok "the owner may switch mode ($OWNER_CODE)" ;;
    400) skipm "owner mode switch — session is not running yet ($OWNER_CODE); needs a live sandbox" ;;
    *)   no "owner may switch mode" "got $OWNER_CODE" ;;
  esac

  skipm "the switch actually reaching the agent — needs a booted sandbox and a turn boundary"
  curl -s -o /dev/null "${OWNER[@]}" -X DELETE "$API/api/sessions/$PSID"
fi
[ -n "${DSID:-}" ] && [ "$DSID" != "null" ] && curl -s -o /dev/null "${OWNER[@]}" -X DELETE "$API/api/sessions/$DSID"

echo ""
echo "== RESULT: $pass passed, $fail failed, $skip skipped =="
[ "$fail" -eq 0 ]
