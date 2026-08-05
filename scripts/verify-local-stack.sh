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
#   bash scripts/verify-local-stack.sh          # full run, provisions real sandboxes (~3 min)
#   bash scripts/verify-local-stack.sh --fast   # no sandboxes, for the inner loop (~15s)
#
# TIERS. --fast keeps every assertion that only needs the API and the database — stack health,
# the access-control walkthrough, governance, multi-tenancy — and skips sections 2 and 3, which
# are the only ones that provision Docker sandboxes and wait on a worker to attach. Those two
# sections are where the minutes are, and nothing in them is a fast check that got slow. Run
# --fast on every change; run the full script before you push. The skipped sections are reported
# as SKIP, never silently dropped, so a fast run cannot be mistaken for a full one.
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

FAST=0
for arg in "$@"; do
  case "$arg" in
    --fast) FAST=1 ;;
    --full) FAST=0 ;;
    *) echo "usage: $0 [--fast|--full]" >&2; exit 2 ;;
  esac
done

API="${API:-http://localhost:5013}"
# The fixture repo, used by sections 2, 3 and 4. Defined here rather than inside section 2 so that
# section 4 still has it when --fast skips the sandbox tier.
REPO_URL="git://git-fixture/fixture.git"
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
# stderr is deliberately NOT swallowed. An earlier version wrote `2>/dev/null` here, so a missing jq
# produced an empty string for every extraction and the script reported a dozen confident failures
# against an API that was answering correctly. A parse error must be loud.
jqr()  { jq -r "$1"; }

sql() { # sql <query>  — test setup only, never used to assert a result the API should report
  MSYS_NO_PATHCONV=1 $COMPOSE exec -T sqlserver /opt/mssql-tools18/bin/sqlcmd \
    -S localhost -U sa -P "$SQL_PW" -C -d "$DB" -h -1 -W -Q "$1" 2>/dev/null
}

# Poll until <predicate> succeeds or <secs> elapse. Returns 1 on timeout.
#
# The predicate is a FUNCTION NAME evaluated in this shell, never a `bash -c` string. An earlier
# version passed "${OWNER[*]}" into `bash -c`, where word-splitting tore
# `-H "X-Local-Dev-Subject: local-owner"` into two arguments — so every poll ran unauthenticated,
# timed out, and reported a lifecycle failure that was really a quoting bug.
wait_for() { # wait_for <secs> <predicate-fn> [args...]
  local deadline=$(( $(date +%s) + $1 )); shift
  while [ "$(date +%s)" -lt "$deadline" ]; do
    if "$@" >/dev/null 2>&1; then return 0; fi
    sleep 2
  done
  return 1
}

worker_running()   { docker ps --format '{{.Names}}' | grep -q "orchestra-worker-$1"; }
# Durable evidence that a sandbox was provisioned. `docker ps` is racy for autonomous jobs: the
# worker exits as soon as its turn ends (or fails), so polling for a RUNNING container reports
# "never provisioned" for a job that provisioned and finished. ContainerId is written at provision
# time and persists. Interactive sessions stay up on an idle timeout, which is why section 3 can
# still assert on a live container.
job_provisioned()  { [ "$(curl -s "${OWNER[@]}" "$API/api/jobs/$1" | jqr '.containerId')" != "null" ]; }
has_events()       { [ "$(curl -s "${OWNER[@]}" "$API/api/jobs/$1/event-log" | jqr 'length')" != "0" ]; }
session_events()   { [ "$(curl -s "${OWNER[@]}" "$API/api/sessions/$1/event-log" | jqr 'length')" != "0" ]; }
job_terminal()     { curl -s "${OWNER[@]}" "$API/api/jobs/$1" | jq -e '.status | test("Completed|Failed|Cancelled")' >/dev/null 2>&1; }
session_attached() { curl -s "${OWNER[@]}" "$API/api/sessions/$1" | jq -e '.status | test("Running|WaitingHuman")' >/dev/null 2>&1; }

# ---------------------------------------------------------------------------
# Preflight.
#
# Every assertion below reads its expected value out of a JSON response, so a missing or broken tool
# does not produce one failure — it produces a dozen, all of them lies about an API that is answering
# correctly. That happened. Check the tools first and refuse to run without them, because a confident
# wrong answer is worse than no answer.
# ---------------------------------------------------------------------------
preflight_failed=0
need() { # need <command> <how to fix>
  if ! command -v "$1" >/dev/null 2>&1; then
    echo "  MISSING  $1 — $2"
    preflight_failed=1
  fi
}

echo "== Preflight =="
need curl   "install curl, or run this from Git Bash"
need jq     "install it (winget install jqlang.jq / brew install jq / apt install jq), then RESTART your shell so PATH picks it up"
need docker "start Docker Desktop"

# Installed is not the same as working: a jq on PATH that cannot parse is the same failure with a
# more confusing signature.
if command -v jq >/dev/null 2>&1 && [ "$(echo '{"a":"ok"}' | jq -r .a 2>/dev/null)" != "ok" ]; then
  echo "  BROKEN   jq is on PATH but cannot parse JSON"
  preflight_failed=1
fi

if [ "$preflight_failed" -ne 0 ]; then
  echo
  echo "Preflight failed — not running the regression, because it would report failures that are not real."
  exit 2
fi

# The stack itself. A connection refused here is worth one clear line, not thirty.
if ! curl -fsS -o /dev/null "$API/health" 2>/dev/null; then
  echo "  UNREACHABLE  $API/health — is the stack up? Run ./dev.sh (and see TESTING-LOCALLY.md)."
  exit 2
fi

# "Something answered" is not "Orchestra answered". A port on a dev machine can be held by an
# entirely different project, and every assertion below would then fail against software that was
# never meant to satisfy them — reporting a broken Orchestra when Orchestra is not even running.
# This has already cost real time. Check identity, not just reachability.
SERVICE=$(curl -fsS "$API/api/health" 2>/dev/null | jq -r '.service // empty' 2>/dev/null)
if [ "$SERVICE" != "Orchestra.Api" ]; then
  echo "  WRONG SERVICE  $API/api/health identifies as '${SERVICE:-<no service field>}', not Orchestra.Api."
  echo "                 Something else is holding that port. Set API=<url> or free the port."
  exit 2
fi

# The seed is what makes the principals deterministic; without it every identity assertion is
# meaningless and the first request would silently make itself the tenant owner.
if [ "$(curl -s "${OWNER[@]}" "$API/api/me" | jq -r '.teams | length' 2>/dev/null)" = "0" ]; then
  echo "  NOT SEEDED   local-owner is on no team. Run: docker compose up -d seed && docker compose logs seed"
  exit 2
fi
echo "  ok — curl, jq, docker, API reachable, seed applied"

echo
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

# Team members must carry a display name. Without it the only identifier is a 12-character principal
# id, and no share picker or member list can be built — you would be asking a human to type an opaque
# id they have no way to discover. This is the read path the portal renders people from.
MEMBERS=$(curl -s "${OWNER[@]}" "$API/api/teams/$TEAM_ID/members")
check "team members carry display names"    "0" "$(echo "$MEMBERS" | jqr '[.[] | select((.displayName // "") == "")] | length')"
check "human members carry an email"        "0" "$(echo "$MEMBERS" | jqr '[.[] | select(.kind == "user" and (.email // "") == "")] | length')"
check "team members carry a principal kind" "0" "$(echo "$MEMBERS" | jqr '[.[] | select((.kind // "") == "")] | length')"

echo
# Sections 2 and 3 are the sandbox tier — the only two that provision containers, and where
# essentially all of the runtime lives. Body left unindented so the diff that introduced the
# tiering stays readable: the guard is the only change.
if [ "$FAST" -eq 1 ]; then
echo "== 2-3. Sandbox tier (job + session lifecycle) =="
sk "job lifecycle: create -> provision -> worker attach -> events -> terminal" \
   "--fast: provisions a real sandbox. Run without --fast before pushing."
sk "session lifecycle: create -> attach -> follow-up -> replay -> end" \
   "--fast: provisions a real sandbox. Run without --fast before pushing."
else

echo "== 2. Job lifecycle: create -> provision -> worker attach -> events -> terminal =="
echo "   (this is the section nothing covered before; it crosses every component)"

JOB=$(curl -s "${OWNER[@]}" "${JSON[@]}" \
  -d "{\"repoUrl\":\"$REPO_URL\",\"branch\":\"main\",\"prompt\":\"Append a line to hello.txt and stop.\",\"title\":\"Local stack lifecycle\"}" \
  $API/api/jobs)
# POST /api/jobs returns {job, task}, not a bare job — it auto-creates a synthetic task so the run is
# attributable. `.id` is null here, which is a script bug, not an API one.
JID=$(echo "$JOB" | jqr '.job.id')

if [ -z "$JID" ] || [ "$JID" = "null" ]; then
  no "create job" "POST /api/jobs returned: $(echo "$JOB" | head -c 300)"
else
  ok "job created ($JID)"

  # 2a. A sandbox is provisioned. This is the step that has never run: the API image had no docker
  #     client, so Process.Start("docker") failed and the job sat in Queued forever.
  if wait_for 180 job_provisioned "$JID"; then
    ok "sandbox provisioned (container $(curl -s "${OWNER[@]}" $API/api/jobs/$JID | jqr '.containerId'))"
  else
    no "sandbox provisioned" "no containerId after 180s; status=$(curl -s "${OWNER[@]}" $API/api/jobs/$JID | jqr '.status'), error=$(curl -s "${OWNER[@]}" $API/api/jobs/$JID | jqr '.errorMessage')"
  fi

  # 2b. The job token actually reached the sandbox. Phase 4's whole point: without it the agent has
  #     no credential and every callback is a 401.
  #     Read via `docker inspect`, not `docker exec` — the container has usually exited by now.
  TOKEN=$(docker inspect "orchestra-worker-$JID" \
    --format '{{range .Config.Env}}{{println .}}{{end}}' 2>/dev/null \
    | sed -n 's/^ORCA_TOKEN=//p' | head -1)
  if [ -n "$TOKEN" ]; then
    ok "sandbox received a job-bound ORCA_TOKEN"
    check "job token is accepted by the API" 200 "$(code -H "Authorization: Bearer $TOKEN" $API/api/jobs/$JID)"
    # The binding is the point of signing the job id rather than trusting ORCA_JOB_ID.
    #
    # 403 AND 404 are both correct refusals, and which one you get is a readability question, not a
    # binding one. RequireJobBinding answers 403 for a job the caller can read but may not act on;
    # here the target is another principal's private session, which the agent cannot read at all, so
    # the endpoint's own 404 lands first. That ordering is right — answering 403 would confirm the
    # session exists to a token with no business knowing.
    if [ -n "$SID" ]; then
      RC=$(code -X POST -H "Authorization: Bearer $TOKEN" "${JSON[@]}" -d '{"text":"x"}' $API/api/jobs/$SID/follow-up)
      case "$RC" in
        403) ok "job token refused against a different job (403 — readable but not actionable)" ;;
        404) ok "job token refused against a different job (404 — not readable, existence not confirmed)" ;;
        *)   no "job token bound to its job" "expected 403 or 404 acting on $SID, got $RC" ;;
      esac
    fi
  else
    no "sandbox received a job-bound ORCA_TOKEN" "ORCA_TOKEN empty — check Orchestra__JobToken__SigningKey on api AND processor"
  fi

  # 2c. Events flow: worker -> Service Bus -> Processor -> database -> API read.
  if wait_for 240 has_events "$JID"; then
    N=$(curl -s "${OWNER[@]}" $API/api/jobs/$JID/event-log | jqr 'length')
    ok "events reached the database via Service Bus + Processor ($N events)"
  else
    no "events reached the database" "event-log still empty after 240s — check: $COMPOSE logs processor"
  fi

  # 2d. Terminal status. Needs a real model to actually finish the turn.
  if [ -n "${FOUNDRY_API_KEY:-}${FOUNDRY_RESOURCE_ID:-}" ]; then
    if wait_for 600 job_terminal "$JID"; then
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
  if wait_for 180 worker_running "$S2"; then
    ok "session sandbox provisioned"
  else
    no "session sandbox provisioned" "status=$(curl -s "${OWNER[@]}" $API/api/sessions/$S2 | jqr '.status')"
  fi

  # A follow-up is only meaningful once the session is attachable; before that the endpoint refuses
  # input for everyone including its owner, and the assertion would be about lifecycle, not authority.
  if wait_for 240 session_attached "$S2"; then
    ok "session reached an attachable status"
    RC=$(code -X POST "${OWNER[@]}" "${JSON[@]}" -d '{"text":"a follow-up from the owner"}' $API/api/sessions/$S2/follow-up)
    check "owner posts a follow-up" 200 "$RC"
    if wait_for 60 session_events "$S2"; then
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
fi  # end sandbox tier (sections 2 and 3)

echo "== 4. Governance =="

# A spend limit is inserted directly: there is no API to create one (they are reconciled from repo
# declarations), and none is seeded, so the enforcement path is live with nothing to enforce. This is
# test setup, not seeding — the assertion below is still made through the product.
# MaxJobsPerDay=0 rather than a dollar limit: it breaches deterministically on the next request,
# where a spend cap would depend on recorded cost. Column names are PeriodDays/LimitUsd/MaxJobsPerDay
# — getting them wrong makes sqlcmd fail silently and the assertion then reports a product bug that
# is really a typo.
sql "DELETE FROM SpendLimits WHERE TenantId='seedtenant01' AND SubjectType='principal' AND SubjectId='$OWNER_ID';
     INSERT INTO SpendLimits (Id, TenantId, SubjectType, SubjectId, PeriodDays, MaxJobsPerDay)
     VALUES (LEFT(REPLACE(CONVERT(nvarchar(36), NEWID()),'-',''),12), 'seedtenant01', 'principal', '$OWNER_ID', 30, 0);" >/dev/null

RC=$(code -X POST "${OWNER[@]}" "${JSON[@]}" -d "{\"repoUrl\":\"$REPO_URL\",\"branch\":\"main\",\"prompt\":\"should be refused\"}" $API/api/jobs)
case "$RC" in
  429) ok "a breached spend limit refuses job creation with 429" ;;
  *)   no "spend limit refuses with 429" "got $RC: $(head -c 300 "$BODY")" ;;
esac

# The same limit, moved to the caller's TEAM. This is the case that was silently inert: both call
# sites omitted teamIds, so ListApplicableAsync saw an empty team list and skipped every team-scoped
# cap. Nothing threw; the cap just never fired.
sql "DELETE FROM SpendLimits WHERE TenantId='seedtenant01';
     INSERT INTO SpendLimits (Id, TenantId, SubjectType, SubjectId, PeriodDays, MaxJobsPerDay)
     VALUES (LEFT(REPLACE(CONVERT(nvarchar(36), NEWID()),'-',''),12), 'seedtenant01', 'team', '$TEAM_ID', 30, 0);" >/dev/null

RC=$(code -X POST "${OWNER[@]}" "${JSON[@]}" -d "{\"repoUrl\":\"$REPO_URL\",\"branch\":\"main\",\"prompt\":\"team cap\"}" $API/api/jobs)
case "$RC" in
  429) ok "a TEAM-scoped spend limit is enforced (was inert before this work)" ;;
  *)   no "team-scoped spend limit enforced" "got $RC — CheckAsync is not seeing the scope's teams" ;;
esac

sql "DELETE FROM SpendLimits WHERE TenantId='seedtenant01';" >/dev/null
check "job creation works again once the limit is removed" 201 \
  "$(code -X POST "${OWNER[@]}" "${JSON[@]}" -d "{\"repoUrl\":\"$REPO_URL\",\"branch\":\"main\",\"prompt\":\"after limit removed\"}" $API/api/jobs)"

# Capability default-deny, asserted with a REAL job token rather than a constructed one.
#
# pr.merge on the agent's OWN job. Deliberately this endpoint and this capability: MergeAuthority runs
# before the "job has no pull request" 400, so the refusal is unambiguously the capability check and
# not body validation. It is also the capability that actually gates factory autonomy — a bad merge is
# the one unrecoverable action (ADR-16, "Provisional").
if [ -n "${TOKEN:-}" ]; then
  RC=$(code -X POST -H "Authorization: Bearer $TOKEN" "${JSON[@]}" -d '{}' $API/api/jobs/$JID/pr/merge)
  case "$RC" in
    403) ok "pr.merge is refused for an agent that does not hold it (default-deny)" ;;
    400) no "capability default-deny" "got 400 — the agent HOLDS pr.merge and was stopped only by having no PR. Default-deny is not in effect." ;;
    *)   no "capability default-deny" "expected 403, got $RC: $(head -c 200 "$BODY")" ;;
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
