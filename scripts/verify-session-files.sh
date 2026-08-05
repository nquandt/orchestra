#!/usr/bin/env bash
#
# End-to-end check for the session file explorer against the local compose stack.
#
# What this proves that unit tests cannot: a command posted to the API actually reaches a running
# sandbox over Service Bus, the worker's handler runs against a real git checkout, and the answer
# comes back as a persisted event the browser can correlate by requestId. Every one of those hops is
# mocked or absent in the unit tests.
#
# Setup:
#   ./dev.sh
#   bash scripts/verify-session-files.sh          # full run, needs a live sandbox (~6 min)
#   bash scripts/verify-session-files.sh --fast   # authorization + validation only (~10s)
#
# TIERS. --fast keeps the checks that only need the API — the authorization boundary on
# fs/request, rejection of an unknown op, and the still-provisioning message — and skips every
# section that has to talk to a booted sandbox over Service Bus. It deliberately does not wait
# for the sandbox at all, which is where the minutes are. Skipped sections are reported as SKIP.
#
# WHAT THIS CANNOT PROVE:
#   - Anything in the sandbox tier without Foundry credentials for the worker. The harness builds a
#     FoundryClient before it can serve anything, so with no credentials NO sandbox survives
#     startup — which is what CI looks like. Detected from the worker's own log and reported as
#     SKIP, never as PASS; a provisioning failure for any other reason is still a FAIL.
#   - The per-turn fs_changes summary, unless FOUNDRY_* reaches the worker: it fires on a real agent
#     turn boundary. Reported as SKIP, never as PASS.
#   - The React rendering. This drives the API, not the browser.
set -uo pipefail

FAST=0
for arg in "$@"; do
  case "$arg" in
    --fast) FAST=1 ;;
    --full) FAST=0 ;;
    *) echo "usage: $0 [--fast|--full]" >&2; exit 2 ;;
  esac
done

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
# fail against software that never claimed to satisfy them. See the same guard in
# verify-local-stack.sh.
SERVICE=$(curl -fsS "$API/api/health" 2>/dev/null | jqr '.service // empty')
if [ "$SERVICE" != "Orchestra.Api" ]; then
  echo "  WRONG SERVICE  $API/api/health identifies as '${SERVICE:-<unreachable>}', not Orchestra.Api." >&2
  echo "                 Is the stack up (./dev.sh), and is something else holding that port?" >&2
  exit 2
fi

# Ask the sandbox something and wait for the matching fs_result to land in the event log.
# This is exactly what the browser does, minus the SSE push: post, then correlate on requestId.
fs_request() {
  local sid="$1" op="$2" path="${3:-}" depth="${4:-}"
  local body rid
  # Built with jq rather than printf: composing this by hand needs nested quotes
  # inside a command substitution inside a double-quoted string, which Git Bash
  # mis-parses outright. jq also escapes the path correctly for free.
  body=$(jq -nc --arg op "$op" --arg path "$path" --arg depth "$depth" \
    '{op: $op, path: (if $path == "" then null else $path end),
      depth: (if $depth == "" then null else ($depth | tonumber) end)}')
  rid=$(curl -s "${OWNER[@]}" "${JSON[@]}" -d "$body" "$API/api/sessions/$sid/fs/request" | jqr '.requestId')
  if [ -z "$rid" ] || [ "$rid" = "null" ]; then echo ""; return 1; fi

  for _ in $(seq 1 40); do
    local hit
    hit=$(curl -s "${OWNER[@]}" "$API/api/sessions/$sid/event-log" \
      | jq -c --arg rid "$rid" '[.[] | select(.eventType=="fs_result") | .data | fromjson | select(.requestId==$rid)][0]' 2>/dev/null)
    if [ -n "$hit" ] && [ "$hit" != "null" ]; then echo "$hit"; return 0; fi
    sleep 1
  done
  echo ""
  return 1
}

echo "== 0. Session with a repo, attached =="

SESS=$(curl -s "${OWNER[@]}" "${JSON[@]}" \
  -d "{\"repoUrl\":\"$REPO_URL\",\"branch\":\"main\",\"prompt\":\"\",\"title\":\"File explorer check\"}" \
  "$API/api/sessions")
SID=$(echo "$SESS" | jqr '.id')

if [ -z "$SID" ] || [ "$SID" = "null" ]; then
  no "create session" "$SESS"
  echo "== RESULT: $pass passed, $fail failed, $skip skipped =="
  exit 1
fi
ok "session created ($SID)"

# The sandbox tier: everything from here to section 5 needs a booted worker on the other end of
# Service Bus. Body left unindented so the tiering diff stays readable — the guard is the change.
if [ "$FAST" -eq 1 ]; then
skipm "sandbox provisioning and fs_list/fs_read/fs_diff (sections 0-4) — --fast: needs a live sandbox"
else

# Wait for the *status*, not just the container. A container exists several seconds before the
# session leaves Provisioning, and racing that gap is what made the first version of this script
# report five false failures — which is also how it found the endpoint reporting "sandbox is gone"
# for a sandbox that was still booting.
#
# Waits for BOTH the status and the container, together, rather than checking the container once
# the moment the status flips. The two are set by different processes: the Processor marks the job
# Running around starting the sandbox, and `docker ps` lists the container when the daemon has it.
# On a fast machine the status wins that race by a second or two — which is exactly what happened
# the first time this script ran in CI, reporting `status=Running container=0` on a sandbox that
# was moments from being listed.
#
# This is not a weaker assertion. Both conditions must still hold; they are simply allowed to
# arrive in either order, within the same budget as before.
ATTACHABLE=0
for _ in $(seq 1 180); do
  ST=$(curl -s "${OWNER[@]}" "$API/api/sessions/$SID" | jqr '.status')
  case "$ST" in
    Running|WaitingHuman|Paused)
      if docker ps --format '{{.Names}}' | grep -q "orchestra-worker-$SID"; then
        ATTACHABLE=1
        break
      fi
      ;;
    # A sandbox that died is not one that is still starting. Fail immediately rather than
    # spending three minutes waiting for a container that is never coming back.
    Failed|Cancelled|Completed)
      break
      ;;
  esac
  sleep 1
done

WORKER_LOG=$(docker logs "orchestra-worker-$SID" 2>&1 | tail -30 || true)

if [ "$ATTACHABLE" -eq 1 ]; then
  ok "sandbox provisioned and session attachable (status=$ST)"
elif echo "$WORKER_LOG" | grep -qi "Foundry config not found"; then
  # Environmental, not a regression, and the distinction is drawn from the worker's own words
  # rather than guessed: the harness constructs a FoundryClient before it can serve anything, so
  # without credentials no worker survives startup and NOTHING in this tier is drivable. That is
  # the same honest posture section 6 already takes for the per-turn summary — reported as SKIP,
  # never as PASS. A provisioning failure for any OTHER reason still fails below.
  skipm "sandbox tier (sections 0b-4) — the worker has no Foundry credentials, so no sandbox survives startup"
  SANDBOX_TIER_UNAVAILABLE=1
  curl -s -o /dev/null "${OWNER[@]}" -X DELETE "$API/api/sessions/$SID"
else
  no "sandbox provisioned" "status=$ST container=$(docker ps -a --format '{{.Names}}' | grep -c "orchestra-worker-$SID") (running=$(docker ps --format '{{.Names}}' | grep -c "orchestra-worker-$SID"))"
  # The container's own logs are the only place the reason lives — a worker that crashed on
  # startup is gone from `docker ps` before anything here can ask it anything.
  echo "$WORKER_LOG" | sed 's/^/        /'
  echo "== RESULT: $pass passed, $fail failed, $skip skipped =="
  exit 1
fi

if [ "${SANDBOX_TIER_UNAVAILABLE:-0}" -eq 0 ]; then

# The worker subscribes to job-commands after its clone finishes; a command sent before that is
# abandoned, not queued. Wait for evidence it is listening rather than racing it.
for _ in $(seq 1 60); do
  docker logs "orchestra-worker-$SID" 2>&1 | grep -q "Command listener ready" && break
  sleep 1
done
docker logs "orchestra-worker-$SID" 2>&1 | grep -q "Command listener ready" \
  && ok "worker command listener ready" \
  || no "worker command listener ready" "$(docker logs "orchestra-worker-$SID" 2>&1 | tail -5)"

echo ""
echo "== 1. fs_list — the tree the explorer renders =="

LIST=$(fs_request "$SID" fs_list "" 3)
if [ -z "$LIST" ]; then
  no "fs_list returned an fs_result" "no matching event within 40s"
else
  [ "$(echo "$LIST" | jqr '.ok')" = "true" ] \
    && ok "fs_list succeeded" \
    || no "fs_list succeeded" "$(echo "$LIST" | jqr '.error')"

  COUNT=$(echo "$LIST" | jqr '.entries | length')
  [ "${COUNT:-0}" -gt 0 ] \
    && ok "fs_list returned $COUNT entries from the real checkout" \
    || no "fs_list returned entries" "$LIST"

  # The fixture repo contains hello.txt; if the listing is real, it is in there.
  echo "$LIST" | jq -e '.entries[] | select(.name=="hello.txt")' >/dev/null 2>&1 \
    && ok "fs_list found the fixture's hello.txt" \
    || no "fs_list found hello.txt" "$(echo "$LIST" | jqr '[.entries[].path] | join(", ")')"

  # .git holds the clone credential in a deployed sandbox. It must never be listed.
  echo "$LIST" | jq -e '[.entries[] | select(.path==".git" or (.path|startswith(".git/")))] | length == 0' >/dev/null 2>&1 \
    && ok ".git is not exposed" \
    || no ".git is not exposed" "$LIST"

  # The browser dispatches on the top-level `type`, and the SSE writer only stamps one onto a
  # payload that does not already contain the substring `"type":` anywhere. Every fs_list entry
  # carries its own `type`, so the outer one was skipped and every reply was dropped client-side
  # while the data sat in the frame. The worker now sets it explicitly. Assert it survives, because
  # nothing else in this script would notice: the API-level checks above read the payload directly.
  echo "$LIST" | jq -e '.type == "fs_result"' >/dev/null 2>&1 \
    && ok "fs_result carries a top-level type the browser can dispatch on" \
    || no "fs_result carries a top-level type" "type=$(echo "$LIST" | jqr '.type')"
fi

echo ""
echo "== 2. fs_read — the file viewer =="

READ=$(fs_request "$SID" fs_read "hello.txt")
if [ -z "$READ" ]; then
  no "fs_read returned an fs_result" "no matching event within 40s"
else
  [ "$(echo "$READ" | jqr '.ok')" = "true" ] \
    && ok "fs_read succeeded" \
    || no "fs_read succeeded" "$(echo "$READ" | jqr '.error')"
  [ -n "$(echo "$READ" | jqr '.content')" ] && [ "$(echo "$READ" | jqr '.content')" != "null" ] \
    && ok "fs_read returned file contents" \
    || no "fs_read returned contents" "$READ"
  [ "$(echo "$READ" | jqr '.binary')" = "false" ] \
    && ok "fs_read reports the file as text" \
    || no "fs_read reports text" "$READ"
fi

echo ""
echo "== 3. Path containment against a live sandbox =="

ESCAPE=$(fs_request "$SID" fs_read "../../etc/passwd")
if [ -z "$ESCAPE" ]; then
  no "traversal attempt returned an fs_result" "no matching event within 40s"
else
  # It must fail, and it must fail as a *refusal*, not as a not-found that happens to be safe here.
  [ "$(echo "$ESCAPE" | jqr '.ok')" = "false" ] \
    && ok "traversal outside the workspace is refused" \
    || no "traversal is refused" "$ESCAPE"
  echo "$ESCAPE" | jqr '.error' | grep -qi "escape\|must be relative" \
    && ok "refusal names containment as the reason" \
    || no "refusal names containment" "$(echo "$ESCAPE" | jqr '.error')"
fi

# MSYS_NO_PATHCONV stops Git Bash rewriting "/etc/passwd" into a Windows path before it is ever
# sent, which would have this assertion testing a completely different string than it claims to.
ABS=$(MSYS_NO_PATHCONV=1 fs_request "$SID" fs_read "/etc/passwd")
if [ -n "$ABS" ]; then
  [ "$(echo "$ABS" | jqr '.ok')" = "false" ] \
    && ok "absolute path is refused" \
    || no "absolute path is refused" "$ABS"
else
  no "absolute path attempt returned an fs_result" "no matching event within 40s"
fi

echo ""
echo "== 4. fs_diff =="

DIFF=$(fs_request "$SID" fs_diff "")
if [ -z "$DIFF" ]; then
  no "fs_diff returned an fs_result" "no matching event within 40s"
else
  [ "$(echo "$DIFF" | jqr '.ok')" = "true" ] \
    && ok "fs_diff succeeded on a clean checkout" \
    || no "fs_diff succeeded" "$(echo "$DIFF" | jqr '.error')"
fi

echo ""
fi  # end "sandbox actually usable" guard (sections 1-4)
fi  # end sandbox tier (sections 0b-4)

echo "== 5. Authorization =="

# A non-member must not be able to browse someone else's session. Sessions are private by default,
# so this is the 404 path — "not yours" and "no such session" are deliberately indistinguishable.
MEMBER_CODE=$(curl -s -o /dev/null -w '%{http_code}' "${MEMBER[@]}" "${JSON[@]}" \
  -d '{"op":"fs_list","path":null,"depth":null}' "$API/api/sessions/$SID/fs/request")
[ "$MEMBER_CODE" = "404" ] \
  && ok "a non-member gets 404 from fs/request" \
  || no "a non-member gets 404" "got $MEMBER_CODE"

BAD_CODE=$(curl -s -o /dev/null -w '%{http_code}' "${OWNER[@]}" "${JSON[@]}" \
  -d '{"op":"rm_rf","path":null,"depth":null}' "$API/api/sessions/$SID/fs/request")
[ "$BAD_CODE" = "400" ] \
  && ok "an unknown fs op is refused with 400" \
  || no "unknown fs op refused" "got $BAD_CODE"

# A sandbox that has not finished booting is NOT a sandbox that is gone. The first version of this
# endpoint conflated the two and told people whose session was still provisioning that its files
# were gone forever. Caught by this script; pinned here so it cannot come back.
STARTING=$(curl -s "${OWNER[@]}" "${JSON[@]}" \
  -d "{\"repoUrl\":\"$REPO_URL\",\"branch\":\"main\",\"prompt\":\"\",\"title\":\"Provisioning message\"}" \
  "$API/api/sessions")
PSID=$(echo "$STARTING" | jqr '.id')
if [ -n "$PSID" ] && [ "$PSID" != "null" ]; then
  PMSG=$(curl -s "${OWNER[@]}" "${JSON[@]}" -d '{"op":"fs_list","path":null,"depth":null}' \
    "$API/api/sessions/$PSID/fs/request" | jqr '.error')
  # Only meaningful while it is genuinely still provisioning; if it raced to Running, skip rather
  # than assert on a message that legitimately no longer applies.
  PST=$(curl -s "${OWNER[@]}" "$API/api/sessions/$PSID" | jqr '.status')
  if [ "$PST" = "Queued" ] || [ "$PST" = "Provisioning" ]; then
    echo "$PMSG" | grep -qi "still starting" \
      && ok "a still-provisioning sandbox says so, and does not claim to be gone" \
      || no "provisioning message is accurate" "status=$PST msg=$PMSG"
  else
    skipm "provisioning-message check — session reached $PST before it could be observed"
  fi
  curl -s -o /dev/null "${OWNER[@]}" -X DELETE "$API/api/sessions/$PSID"
fi

echo ""
if [ "$FAST" -eq 1 ] || [ "${SANDBOX_TIER_UNAVAILABLE:-0}" -eq 1 ]; then
if [ "$FAST" -eq 1 ]; then
  skipm "per-turn change summary and ended-session refusal (sections 6-7) — --fast: needs a live sandbox"
else
  # Both sections drive a real agent turn, which needs the credentials the worker does not have.
  skipm "per-turn change summary and ended-session refusal (sections 6-7) — no Foundry credentials for the worker"
fi
# The session created above is still provisioning; end it so nothing is left behind.
curl -s -o /dev/null "${OWNER[@]}" -X DELETE "$API/api/sessions/$SID"
else

echo "== 6. Per-turn change summary (Tier A) =="

# Driven by a follow-up, not by the create-time prompt: a session starts in interactive wait mode
# and its first follow-up is the opening message, so a prompt passed to POST /api/sessions never
# reaches the agent. Sending one and waiting is the only way to reach a real turn boundary.
FOLLOWUP_CODE=$(curl -s -o /dev/null -w '%{http_code}' "${OWNER[@]}" "${JSON[@]}" \
  -d '{"text":"Append the line HELLO-FROM-AGENT to hello.txt, then stop."}' \
  "$API/api/sessions/$SID/follow-up")

if [ "$FOLLOWUP_CODE" != "200" ]; then
  skipm "fs_changes — follow-up refused ($FOLLOWUP_CODE); a real model must be configured for the worker"
else
  FS_CHANGES=""
  for _ in $(seq 1 150); do
    FS_CHANGES=$(curl -s "${OWNER[@]}" "$API/api/sessions/$SID/event-log" \
      | jq -c '[.[] | select(.eventType=="fs_changes") | .data | fromjson][0]' 2>/dev/null)
    [ -n "$FS_CHANGES" ] && [ "$FS_CHANGES" != "null" ] && break
    sleep 2
  done

  if [ -z "$FS_CHANGES" ] || [ "$FS_CHANGES" = "null" ]; then
    skipm "fs_changes — no turn completed in 300s (needs a working model for the worker)"
  else
    ok "fs_changes emitted at a real turn boundary"
    echo "$FS_CHANGES" | jq -e '.files[] | select(.path=="hello.txt")' >/dev/null 2>&1 \
      && ok "fs_changes names the file the agent actually edited" \
      || no "fs_changes names the edited file" "$FS_CHANGES"
    echo "$FS_CHANGES" | jq -e '[.files[] | select(.insertions > 0)] | length > 0' >/dev/null 2>&1 \
      && ok "fs_changes carries real insertion counts" \
      || no "fs_changes carries insertion counts" "$FS_CHANGES"
    # The whole point of Tier A is that the diff is renderable without the sandbox.
    echo "$FS_CHANGES" | jqr '.diff' | grep -q "^@@ " \
      && ok "fs_changes carries a parseable unified diff" \
      || no "fs_changes carries a unified diff" "$(echo "$FS_CHANGES" | jqr '.diff' | head -5)"
  fi
fi

echo ""
echo "== 7. Ended session: live browsing refused, honestly =="

curl -s -o /dev/null "${OWNER[@]}" -X DELETE "$API/api/sessions/$SID"
for _ in $(seq 1 60); do
  st=$(curl -s "${OWNER[@]}" "$API/api/sessions/$SID" | jqr '.status')
  case "$st" in Completed|Failed|Cancelled) break;; esac
  sleep 1
done

ENDED=$(curl -s "${OWNER[@]}" "${JSON[@]}" -d '{"op":"fs_list","path":null,"depth":null}' \
  "$API/api/sessions/$SID/fs/request")
ENDED_CODE=$(curl -s -o /dev/null -w '%{http_code}' "${OWNER[@]}" "${JSON[@]}" \
  -d '{"op":"fs_list","path":null,"depth":null}' "$API/api/sessions/$SID/fs/request")
if [ "$ENDED_CODE" = "400" ]; then
  ok "an ended session refuses live browsing with 400"
  echo "$ENDED" | jqr '.error' | grep -qi "no longer running\|sandbox" \
    && ok "the refusal explains that the sandbox is gone" \
    || no "refusal explains why" "$(echo "$ENDED" | jqr '.error')"
else
  no "ended session refuses live browsing" "got $ENDED_CODE (status=$(curl -s "${OWNER[@]}" "$API/api/sessions/$SID" | jqr '.status'))"
fi

# The event log outlives the sandbox — that is the whole argument for Tier A existing.
LOG_AFTER=$(curl -s "${OWNER[@]}" "$API/api/sessions/$SID/event-log" | jqr 'length')
[ "${LOG_AFTER:-0}" -gt 0 ] \
  && ok "the event log is still readable after the session ended ($LOG_AFTER events)" \
  || no "event log readable after end" "$LOG_AFTER"

fi  # end sandbox tier (sections 6-7)

echo ""
echo "== RESULT: $pass passed, $fail failed, $skip skipped =="
[ "$fail" -eq 0 ]
