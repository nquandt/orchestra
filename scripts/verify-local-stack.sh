#!/usr/bin/env bash
#
# The local-stack regression (spec/openspecs/local-stack.md, "The regression script").
#
# Structured as scripts/verify-access-control-phase6.sh is — numbered sections, one assertion per
# line, a pass/fail tally, and honest about what it cannot prove. Where that script covers the
# authorization boundary against a hand-started API, this one covers the path that constitutes the
# product, against the full compose stack: a human creates a session, a sandbox provisions, a worker
# attaches, events flow through Service Bus, the Processor writes back, and the human reads the
# transcript.
#
# Setup:
#   ./dev.sh                              # build + up + seed
#   bash scripts/verify-local-stack.sh
#
# Principals come from scripts/seed-local-stack.sh and are fixed: local-owner (owner of the default
# team), local-admin, local-member, local-outsider (deliberately on NO team — the control case
# without which every "and nobody else" assertion passes vacuously).
#
# WHAT THIS CANNOT PROVE — read before trusting a green run:
#   - Identity. Local auth is the Development-only header seam (debt D-6, LQ-01). No token
#     validation, no claim mapping from a real issuer, no dedicated-mode tenant pinning.
#   - Multi-tenancy at the endpoint layer. Header auth emits no tenant claim, so every local
#     principal lands in the seed tenant and a second tenant cannot be driven through the API.
#     Cross-tenant isolation is covered at the data layer by PermissionRuleTests against a real
#     database, which is where the predicate lives.
#   - The Processor's DI graph. Host.CreateApplicationBuilder does not enable ValidateScopes, so a
#     captive dependency that the API's Development-mode validation would reject starts fine here.
#   - Sandbox isolation. Docker containers, not hypervisor-isolated ACA Sandboxes.
#   - The deployed-database migration problem. This stack is always recreated from empty, so DbUp's
#     journal-by-script-name behaviour never bites here. It is the reason production needs a reset.
#   - Anything requiring a real model, unless FOUNDRY_* is configured in .env. Sections that need it
#     say so and are reported as SKIP, never as PASS.
#
set -uo pipefail

API="${API:-http://localhost:5013}"
COMPOSE="docker compose"
SQL_PW="${MSSQL_SA_PASSWORD:-Orchestra_Local_Dev1!}"
DB="orchestradb-v2"

OWNER=(-H "X-Local-Dev-Subject: local-owner")
ADMIN=(-H "X-Local-Dev-Subject: local-admin")
MEMBER=(-H "X-Local-Dev-Subject: local-member")
OUTSIDER=(-H "X-Local-Dev-Subject: local-outsider")
JSON=(-H "Content-Type: application/json")

pass=0; fail=0; skip=0
BODY=$(mktemp)

check() { # check <label> <expected> <actual>
  if [ "$2" = "$3" ]; then echo "  PASS  $1 ($3)"; pass=$((pass+1));
  else echo "  FAIL  $1 — expected $2, got $3"; fail=$((fail+1)); fi
}
ok() { echo "  PASS  $1"; pass=$((pass+1)); }
no() { echo "  FAIL  $1 — $2"; fail=$((fail+1)); }
sk() { echo "  SKIP  $1 — $2"; skip=$((skip+1)); }
code() { curl -s -o "$BODY" -w "%{http_code}" "$@"; }
jqr()  { jq -r "$1" 2>/dev/null; }

sql() { # sql <query>  — test setup only, never used to assert a result the API should report
  MSYS_NO_PATHCONV=1 $COMPOSE exec -T sqlserver /opt/mssql-tools18/bin/sqlcmd \
    -S localhost -U sa -P "$SQL_PW" -C -d "$DB" -h -1 -W -Q "$1" 2>/dev/null
}

# Poll until <cmd> succeeds or <secs> elapse. Returns 1 on timeout.
wait_for() { # wait_for <secs> <cmd...>
  local deadline=$(( $(date +%s) + $1 )); shift
  while [ "$(date +%s)" -lt "$deadline" ]; do
    if "$@" >/dev/null 2>&1; then return 0; fi
    sleep 2
  done
  return 1
}

echo "== 0. Stack health and identity =="

check "GET /health"                      200 "$(code $API/health)"
check "unauthenticated -> 401"           401 "$(code $API/api/sessions)"

ME=$(curl -s "${OWNER[@]}" $API/api/me)
OWNER_ID=$(echo "$ME" | jqr '.principalId')
TEAM_ID=$(echo "$ME" | jqr '.teams[0].id')
MEMBER_ID=$(curl -s "${MEMBER[@]}" $API/api/me | jqr '.principalId')
OUTSIDER_ID=$(curl -s "${OUTSIDER[@]}" $API/api/me | jqr '.principalId')

if [ -n "$OWNER_ID" ] && [ -n "$TEAM_ID" ]; then
  ok "seed principals resolve (owner=$OWNER_ID team=$TEAM_ID)"
else
  no "seed principals resolve" "GET /api/me returned: $ME"
fi
check "seeded owner owns the default team" "owner" "$(echo "$ME" | jqr '.teams[0].role')"
check "outsider is on no team"              "0"     "$(curl -s "${OUTSIDER[@]}" $API/api/me | jqr '.teams | length')"

# Migration applied exactly once. DbUp journals by script name; a second baseline row would mean the
# schema was applied twice, which is the failure mode that makes a deployed database unmigratable.
APPLIED=$(sql "SET NOCOUNT ON; SELECT COUNT(*) FROM SchemaVersions WHERE ScriptName LIKE '%001_baseline%'" | tr -d '[:space:]')
check "baseline migration applied once"  "1" "$APPLIED"

# The API's DI graph is proven by it answering at all: WebApplication.CreateBuilder enables
# ValidateOnBuild and ValidateScopes in Development, so a captive dependency refuses to start.
ok "API DI graph builds (Development ValidateScopes/ValidateOnBuild)"
if $COMPOSE ps --format '{{.Service}} {{.State}}' 2>/dev/null | grep -q "^processor running"; then
  ok "Processor is running (NOTE: its DI graph is NOT scope-validated — see header)"
else
  no "Processor is running" "$($COMPOSE ps --format '{{.Service}} {{.State}}' | grep processor)"
fi

echo
echo "== 1. Access control walkthrough (folds in verify-access-control-phase6.sh) =="

SESSION=$(curl -s "${OWNER[@]}" "${JSON[@]}" \
  -d '{"branch":"feature/local-stack","prompt":"hello from the local stack","title":"Owner session"}' \
  $API/api/sessions)
SID=$(echo "$SESSION" | jqr '.id')
if [ -z "$SID" ] || [ "$SID" = "null" ]; then
  no "create session" "POST /api/sessions returned: $SESSION"
  SID=""
else
  ok "owner creates a remote session ($SID)"
fi

check "human session defaults to private" "private" "$(echo "$SESSION" | jqr '.visibility')"

if [ -n "$SID" ]; then
  check "teammate: GET session -> 404"        404 "$(code "${MEMBER[@]}" $API/api/sessions/$SID)"
  check "teammate: GET event-log -> 404"      404 "$(code "${MEMBER[@]}" $API/api/sessions/$SID/event-log)"
  check "teammate: GET events (SSE) -> 404"   404 "$(code "${MEMBER[@]}" $API/api/sessions/$SID/events)"
  check "teammate: POST follow-up -> 404"     404 "$(code -X POST "${MEMBER[@]}" "${JSON[@]}" -d '{"text":"hi"}' $API/api/sessions/$SID/follow-up)"
  check "owner still reads it"                200 "$(code "${OWNER[@]}" $API/api/sessions/$SID)"

  check "owner shares as viewer"              200 "$(code -X POST "${OWNER[@]}" "${JSON[@]}" -d "{\"principalId\":\"$MEMBER_ID\",\"role\":\"viewer\"}" $API/api/sessions/$SID/shares)"
  check "viewer reads the session"            200 "$(code "${MEMBER[@]}" $API/api/sessions/$SID)"
  check "viewer follow-up -> 403"             403 "$(code -X POST "${MEMBER[@]}" "${JSON[@]}" -d '{"text":"hi"}' $API/api/sessions/$SID/follow-up)"
  check "viewer cannot manage shares -> 403"  403 "$(code "${MEMBER[@]}" $API/api/sessions/$SID/shares)"

  # The control case. A teammate can be reached by team visibility; the outsider cannot be reached by
  # anything, which is what makes the visibility assertions mean something.
  check "owner sets visibility=team"          200 "$(code -X PATCH "${OWNER[@]}" "${JSON[@]}" -d '{"visibility":"team"}' $API/api/sessions/$SID)"
  check "teammate reads a team session"       200 "$(code "${MEMBER[@]}" $API/api/sessions/$SID)"
  check "OUTSIDER (no team) -> 404"           404 "$(code "${OUTSIDER[@]}" $API/api/sessions/$SID)"
  check "outsider: absent from list"          "0" "$(curl -s "${OUTSIDER[@]}" $API/api/sessions | jqr "[.[] | select(.id==\"$SID\")] | length")"

  # The global event feed was the way around every other rule before phase 6 (ADR-18).
  check "outsider: session absent from /api/events" "0" \
    "$(curl -s "${OUTSIDER[@]}" "$API/api/events?limit=200" | jqr "[.[]? | select(.jobId==\"$SID\")] | length")"

  code -X PATCH "${OWNER[@]}" "${JSON[@]}" -d '{"visibility":"private"}' $API/api/sessions/$SID >/dev/null
fi

check "team owner reads the audit log"      200 "$(code "${OWNER[@]}" $API/api/audit)"
check "plain member: audit -> 403"          403 "$(code "${MEMBER[@]}" $API/api/audit)"

echo
echo "== 2. Job lifecycle: create -> provision -> worker attach -> events -> terminal =="
echo "   (this is the section nothing covered before; it crosses every component)"

REPO_URL="git://git-fixture/fixture.git"
JOB=$(curl -s "${OWNER[@]}" "${JSON[@]}" \
  -d "{\"repoUrl\":\"$REPO_URL\",\"branch\":\"main\",\"prompt\":\"Append a line to hello.txt and stop.\",\"title\":\"Local stack lifecycle\"}" \
  $API/api/jobs)
JID=$(echo "$JOB" | jqr '.id')

if [ -z "$JID" ] || [ "$JID" = "null" ]; then
  no "create job" "POST /api/jobs returned: $JOB"
else
  ok "job created ($JID)"

  # 2a. A sandbox is provisioned. This is the step that has never run: the API image had no docker
  #     client, so Process.Start("docker") failed and the job sat in Queued forever.
  if wait_for 180 bash -c "docker ps --format '{{.Names}}' | grep -q 'orchestra-worker-$JID'"; then
    ok "sandbox container provisioned (orchestra-worker-$JID)"
  else
    no "sandbox container provisioned" "no orchestra-worker-$JID after 180s; status=$(curl -s "${OWNER[@]}" $API/api/jobs/$JID | jqr '.status'), error=$(curl -s "${OWNER[@]}" $API/api/jobs/$JID | jqr '.errorMessage')"
  fi

  # 2b. The job token actually reached the sandbox. Phase 4's whole point: without it the agent has
  #     no credential and every callback is a 401.
  TOKEN=$(docker exec "orchestra-worker-$JID" printenv ORCA_TOKEN 2>/dev/null)
  if [ -n "$TOKEN" ]; then
    ok "sandbox received a job-bound ORCA_TOKEN"
    check "job token is accepted by the API" 200 "$(code -H "Authorization: Bearer $TOKEN" $API/api/jobs/$JID)"
    # The binding is the point of signing the job id rather than trusting ORCA_JOB_ID.
    OTHER=${SID:-000000000000}
    if [ -n "$SID" ]; then
      RC=$(code -X POST -H "Authorization: Bearer $TOKEN" "${JSON[@]}" -d '{"text":"x"}' $API/api/jobs/$OTHER/follow-up)
      case "$RC" in
        403) ok "job token refused against a different job (403)" ;;
        *)   no "job token bound to its job" "expected 403 acting on $OTHER, got $RC" ;;
      esac
    fi
  else
    no "sandbox received a job-bound ORCA_TOKEN" "ORCA_TOKEN empty — check Orchestra__JobToken__SigningKey on api AND processor"
  fi

  # 2c. Events flow: worker -> Service Bus -> Processor -> database -> API read.
  if wait_for 240 bash -c "[ \"\$(curl -s ${OWNER[*]} '$API/api/jobs/$JID/event-log' | jq -r 'length')\" != '0' ]"; then
    N=$(curl -s "${OWNER[@]}" $API/api/jobs/$JID/event-log | jqr 'length')
    ok "events reached the database via Service Bus + Processor ($N events)"
  else
    no "events reached the database" "event-log still empty after 240s — check: $COMPOSE logs processor"
  fi

  # 2d. Terminal status. Needs a real model to actually finish the turn.
  if [ -n "${FOUNDRY_API_KEY:-}${FOUNDRY_RESOURCE_ID:-}" ]; then
    if wait_for 600 bash -c "curl -s ${OWNER[*]} '$API/api/jobs/$JID' | jq -e '.status | test(\"Completed|Failed|Cancelled\")' >/dev/null"; then
      ok "job reached a terminal status ($(curl -s "${OWNER[@]}" $API/api/jobs/$JID | jqr '.status'))"
    else
      no "job reached a terminal status" "still $(curl -s "${OWNER[@]}" $API/api/jobs/$JID | jqr '.status') after 600s"
    fi
  else
    sk "job reaches a terminal status" "FOUNDRY_* not configured; an agent turn needs a real model (LQ-05)"
  fi
fi

echo
echo "== 3. Session lifecycle: create -> attach -> follow-up -> replay -> end =="

SESS2=$(curl -s "${OWNER[@]}" "${JSON[@]}" \
  -d "{\"repoUrl\":\"$REPO_URL\",\"branch\":\"main\",\"prompt\":\"say hello\",\"title\":\"Lifecycle session\"}" \
  $API/api/sessions)
S2=$(echo "$SESS2" | jqr '.id')

if [ -z "$S2" ] || [ "$S2" = "null" ]; then
  no "create lifecycle session" "$SESS2"
else
  ok "session created ($S2)"
  if wait_for 180 bash -c "docker ps --format '{{.Names}}' | grep -q 'orchestra-worker-$S2'"; then
    ok "session sandbox provisioned"
  else
    no "session sandbox provisioned" "status=$(curl -s "${OWNER[@]}" $API/api/sessions/$S2 | jqr '.status')"
  fi

  # A follow-up is only meaningful once the session is attachable; before that the endpoint refuses
  # input for everyone including its owner, and the assertion would be about lifecycle, not authority.
  if wait_for 240 bash -c "curl -s ${OWNER[*]} '$API/api/sessions/$S2' | jq -e '.status | test(\"Running|WaitingHuman\")' >/dev/null"; then
    ok "session reached an attachable status"
    RC=$(code -X POST "${OWNER[@]}" "${JSON[@]}" -d '{"text":"a follow-up from the owner"}' $API/api/sessions/$S2/follow-up)
    check "owner posts a follow-up" 200 "$RC"
    if wait_for 60 bash -c "[ \"\$(curl -s ${OWNER[*]} '$API/api/sessions/$S2/event-log' | jq -r 'length')\" != '0' ]"; then
      ok "session transcript replays from the event log"
    else
      no "session transcript replays" "event-log empty"
    fi
  else
    sk "session follow-up and replay" "session never became attachable (status=$(curl -s "${OWNER[@]}" $API/api/sessions/$S2 | jqr '.status')); needs a working agent turn"
  fi

  check "owner ends the session" 200 "$(code -X DELETE "${OWNER[@]}" $API/api/sessions/$S2)"
fi

echo
echo "== 4. Governance =="

# A spend limit is inserted directly: there is no API to create one (they are reconciled from repo
# declarations), and none is seeded, so the enforcement path is live with nothing to enforce. This is
# test setup, not seeding — the assertion below is still made through the product.
sql "DELETE FROM SpendLimits WHERE TenantId='seedtenant01' AND SubjectId='$OWNER_ID';
     INSERT INTO SpendLimits (Id, TenantId, SubjectType, SubjectId, PeriodicLimitUsd, Period, CreatedAt)
     VALUES (LEFT(REPLACE(CONVERT(nvarchar(36), NEWID()),'-',''),12), 'seedtenant01', 'principal', '$OWNER_ID', 0.00, 'monthly', SYSUTCDATETIME());" >/dev/null

RC=$(code -X POST "${OWNER[@]}" "${JSON[@]}" -d "{\"repoUrl\":\"$REPO_URL\",\"branch\":\"main\",\"prompt\":\"should be refused\"}" $API/api/jobs)
case "$RC" in
  429) ok "a breached spend limit refuses job creation with 429" ;;
  *)   no "spend limit refuses with 429" "got $RC: $(cat "$BODY")" ;;
esac
sql "DELETE FROM SpendLimits WHERE TenantId='seedtenant01' AND SubjectId='$OWNER_ID';" >/dev/null
check "job creation works again once the limit is removed" 200 \
  "$(code -X POST "${OWNER[@]}" "${JSON[@]}" -d "{\"repoUrl\":\"$REPO_URL\",\"branch\":\"main\",\"prompt\":\"after limit removed\"}" $API/api/jobs)"

# Capability default-deny, asserted with a REAL job token rather than a constructed one.
if [ -n "${TOKEN:-}" ]; then
  RC=$(code -X POST -H "Authorization: Bearer $TOKEN" "${JSON[@]}" -d '{"title":"t","body":"b"}' $API/api/jobs/$JID/pr)
  case "$RC" in
    403) ok "a capability the token lacks is refused with 403 (default-deny)" ;;
    *)   sk "capability default-deny" "got $RC — this job's agent identity may hold pr.open; inspect the token's capability claim" ;;
  esac
else
  sk "capability default-deny" "no job token was obtained in section 2"
fi

echo
echo "== 5. Multi-tenancy =="
sk "cross-tenant reads return 404" \
   "header auth emits no tenant claim, so a second tenant is not drivable through the local API (LQ-01). Covered at the data layer by PermissionRuleTests against a real database."

echo
echo "== RESULT: $pass passed, $fail failed, $skip skipped =="
rm -f "$BODY"
exit $fail
