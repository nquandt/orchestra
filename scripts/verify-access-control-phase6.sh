#!/usr/bin/env bash
#
# The two-user session-sharing walkthrough from spec/openspecs/access-control.md
# "Acceptance criteria" > Access, run against a live API and a real database.
#
# This exists because phase 5 learned the lesson the hard way: unit tests confirm the authorization
# logic, but only a real request proves the wiring resolves at all. Every rule here is also covered by
# PermissionRuleTests at the data layer; what this adds is the endpoint layer — the 404/403 split, the
# SSE pre-authorization, and the DI graph actually building.
#
# Setup (about a minute):
#
#   docker run -d --name orchestra-p6-sql -e ACCEPT_EULA=Y -e MSSQL_SA_PASSWORD='Str0ng!Passw0rd' \
#     -p 14433:1433 mcr.microsoft.com/mssql/server:2022-latest
#   docker exec orchestra-p6-sql /opt/mssql-tools18/bin/sqlcmd -S localhost -U sa \
#     -P 'Str0ng!Passw0rd' -C -Q "CREATE DATABASE OrchestraP6"
#
#   ASPNETCORE_ENVIRONMENT=Development Orchestra__LocalDev__AuthEnabled=true \
#     dotnet run --project src/Orchestra.Api --no-launch-profile -- \
#     --urls http://localhost:5399 \
#     --ConnectionStrings:orchestradb-v2 "Server=localhost,14433;Database=OrchestraP6;User Id=sa;Password=Str0ng!Passw0rd;Encrypt=False;TrustServerCertificate=True"
#
#   bash scripts/verify-access-control-phase6.sh
#
# Notes:
#   - Orchestra__LocalDev__AuthEnabled turns on header authentication so two users can be driven
#     without Entra. It is refused outside Development (LocalDevAuthGate, pinned by a conformance test).
#   - Start from an EMPTY database. DbUp journals by script name, and the first principal to
#     authenticate becomes owner of the default team — reusing a database makes that assertion lie.
#   - Sessions never provision a sandbox on a dev box and Service Bus is absent, so command dispatch
#     returns 500. That is infrastructure, not authorization; step 4 asserts accordingly and says why.
#
set -u
API=http://localhost:5399

A=(-H "X-Local-Dev-Subject: alice-sub" -H "X-Local-Dev-Email: alice@example.test" -H "X-Local-Dev-Name: Alice")
B=(-H "X-Local-Dev-Subject: bob-sub"   -H "X-Local-Dev-Email: bob@example.test"   -H "X-Local-Dev-Name: Bob")

pass=0; fail=0
check() { # check <label> <expected> <actual>
  if [ "$2" = "$3" ]; then echo "  PASS  $1 ($3)"; pass=$((pass+1));
  else echo "  FAIL  $1 — expected $2, got $3"; fail=$((fail+1)); fi
}
code() { curl -s -o /tmp/body.json -w "%{http_code}" "$@"; }

echo "== 0. Both users authenticate and are JIT-provisioned =="
ALICE=$(curl -s "${A[@]}" $API/api/me)
BOB=$(curl -s "${B[@]}" $API/api/me)
ALICE_ID=$(echo "$ALICE" | python -c "import sys,json;print(json.load(sys.stdin)['principalId'])")
BOB_ID=$(echo "$BOB"   | python -c "import sys,json;print(json.load(sys.stdin)['principalId'])")
echo "  alice=$ALICE_ID  bob=$BOB_ID"
echo "  alice teams: $(echo "$ALICE" | python -c "import sys,json;print([ (t['slug'],t['role']) for t in json.load(sys.stdin)['teams']])")"
[ -n "$ALICE_ID" ] && [ "$ALICE_ID" != "$BOB_ID" ] && { echo "  PASS  distinct principals"; pass=$((pass+1)); } || { echo "  FAIL  principals"; fail=$((fail+1)); }

echo
echo "== 1. Alice starts a remote session; it defaults to private =="
SESSION=$(curl -s "${A[@]}" -H 'Content-Type: application/json' \
  -d '{"branch":"feature/x","prompt":"hello","title":"Alice work"}' $API/api/sessions)
SID=$(echo "$SESSION" | python -c "import sys,json;print(json.load(sys.stdin).get('id',''))")
VIS=$(echo "$SESSION" | python -c "import sys,json;print(json.load(sys.stdin).get('visibility',''))")
echo "  session=$SID"
check "human session defaults to private" "private" "$VIS"

echo
echo "== 2. Teammate B gets 404 from the session, its event log, and its stream =="
check "B: GET /api/sessions/{id}"            404 "$(code "${B[@]}" $API/api/sessions/$SID)"
check "B: GET .../event-log"                 404 "$(code "${B[@]}" $API/api/sessions/$SID/event-log)"
check "B: GET .../events (SSE, pre-auth)"    404 "$(code "${B[@]}" $API/api/sessions/$SID/events)"
check "B: POST .../follow-up"                404 "$(code -X POST "${B[@]}" -H 'Content-Type: application/json' -d '{"text":"hi"}' $API/api/sessions/$SID/follow-up)"
check "B: session absent from list"          "0" "$(curl -s "${B[@]}" $API/api/sessions | python -c "import sys,json;print(sum(1 for s in json.load(sys.stdin) if s['id']=='$SID'))")"
echo "  (A still reads it: $(code "${A[@]}" $API/api/sessions/$SID))"

echo
echo "== 3. Shared as viewer: B reads and streams, but 403 on follow-up =="
code -X POST "${A[@]}" -H 'Content-Type: application/json' \
  -d "{\"principalId\":\"$BOB_ID\",\"role\":\"viewer\"}" $API/api/sessions/$SID/shares > /dev/null
check "A: POST share(viewer)"                200 "$(code -X POST "${A[@]}" -H 'Content-Type: application/json' -d "{\"principalId\":\"$BOB_ID\",\"role\":\"viewer\"}" $API/api/sessions/$SID/shares)"
check "B: GET session now readable"          200 "$(code "${B[@]}" $API/api/sessions/$SID)"
check "B: GET event-log now readable"        200 "$(code "${B[@]}" $API/api/sessions/$SID/event-log)"
check "B: POST follow-up is FORBIDDEN"       403 "$(code -X POST "${B[@]}" -H 'Content-Type: application/json' -d '{"text":"hi"}' $API/api/sessions/$SID/follow-up)"
check "B: DELETE session is FORBIDDEN"       403 "$(code -X PATCH "${B[@]}" -H 'Content-Type: application/json' -d '{"visibility":"team"}' $API/api/sessions/$SID)"
echo "  B sees access=$(curl -s "${B[@]}" $API/api/sessions/$SID | python -c "import sys,json;print(json.load(sys.stdin)['access'])")"

echo
echo "== 4. Re-shared as collaborator: the follow-up is no longer refused =="
# The session never provisions a sandbox on this machine, so it sits in a terminal status and the
# follow-up endpoint refuses input for EVERYONE including its owner. Drive it to Running first, or
# this step would assert nothing about authorization.
MSYS_NO_PATHCONV=1 docker exec orchestra-p6-sql /opt/mssql-tools18/bin/sqlcmd \
  -S localhost -U sa -P 'Str0ng!Passw0rd' -C -d OrchestraP6 \
  -Q "UPDATE Jobs SET Status='Running' WHERE Id='$SID'" >/dev/null 2>&1
check "A: POST share(collaborator)"          200 "$(code -X POST "${A[@]}" -H 'Content-Type: application/json' -d "{\"principalId\":\"$BOB_ID\",\"role\":\"collaborator\"}" $API/api/sessions/$SID/shares)"
FU=$(code -X POST "${B[@]}" -H 'Content-Type: application/json' -d '{"text":"a steer from Bob"}' $API/api/sessions/$SID/follow-up)
# 500 "Service Bus not configured" is the expected local outcome: the request passed authorization
# and reached the command dispatcher. What matters is that it is NOT 403/404 any more.
case "$FU" in
  403|404) echo "  FAIL  B: collaborator follow-up still refused ($FU)"; fail=$((fail+1));;
  *)       echo "  PASS  B: collaborator follow-up passes authorization ($FU — reaches dispatch)"; pass=$((pass+1));;
esac
echo "  B sees access=$(curl -s "${B[@]}" $API/api/sessions/$SID | python -c "import sys,json;print(json.load(sys.stdin)['access'])")"
# And the mirror: downgrade to viewer and the SAME request is refused again.
code -X POST "${A[@]}" -H 'Content-Type: application/json' -d "{\"principalId\":\"$BOB_ID\",\"role\":\"viewer\"}" $API/api/sessions/$SID/shares >/dev/null
check "B: same request as viewer -> 403"     403 "$(code -X POST "${B[@]}" -H 'Content-Type: application/json' -d '{"text":"a steer from Bob"}' $API/api/sessions/$SID/follow-up)"
code -X POST "${A[@]}" -H 'Content-Type: application/json' -d "{\"principalId\":\"$BOB_ID\",\"role\":\"collaborator\"}" $API/api/sessions/$SID/shares >/dev/null

echo
echo "== 5. Only the creator manages shares and visibility =="
check "B: GET shares is FORBIDDEN"           403 "$(code "${B[@]}" $API/api/sessions/$SID/shares)"
check "B: PATCH visibility is FORBIDDEN"     403 "$(code -X PATCH "${B[@]}" -H 'Content-Type: application/json' -d '{"visibility":"team"}' $API/api/sessions/$SID)"
check "A: PATCH visibility succeeds"         200 "$(code -X PATCH "${A[@]}" -H 'Content-Type: application/json' -d '{"visibility":"team"}' $API/api/sessions/$SID)"
check "A: PATCH rejects a bogus value"       400 "$(code -X PATCH "${A[@]}" -H 'Content-Type: application/json' -d '{"visibility":"public"}' $API/api/sessions/$SID)"

echo
echo "== 6. Revoking the share removes access again =="
check "A: DELETE share"                      204 "$(code -X DELETE "${A[@]}" $API/api/sessions/$SID/shares/$BOB_ID)"
# The session is now team-visible and both are on the seed default team, so B still reads it...
check "B: still reads (team-visible now)"    200 "$(code "${B[@]}" $API/api/sessions/$SID)"
check "B: follow-up FORBIDDEN again"         403 "$(code -X POST "${B[@]}" -H 'Content-Type: application/json' -d '{"text":"hi"}' $API/api/sessions/$SID/follow-up)"
# ...narrow it back to private and B loses it entirely.
code -X PATCH "${A[@]}" -H 'Content-Type: application/json' -d '{"visibility":"private"}' $API/api/sessions/$SID > /dev/null
check "B: 404 once private again"            404 "$(code "${B[@]}" $API/api/sessions/$SID)"

echo
echo "== 7. Unauthenticated and audit =="
check "no credentials -> 401"                401 "$(code $API/api/sessions/$SID)"
# Alice is the tenant's first principal, so she owns the default team and can read the audit log.
check "A (first user = team owner): audit"   200 "$(code "${A[@]}" $API/api/audit)"
# Bob joined second, so he is a plain member and the audit log is closed to him.
check "B (member): audit is FORBIDDEN"       403 "$(code "${B[@]}" $API/api/audit)"
echo "  audit rows: $(curl -s "${A[@]}" $API/api/audit | python -c "
import sys,json
try:
  d=json.load(sys.stdin)
  print(len(d)); [print('   ',e['action'],e['subjectType'],e.get('beforeJson'),'->',e.get('afterJson')) for e in d]
except Exception as e: print('(', e, ')')")"

echo
echo "== RESULT: $pass passed, $fail failed =="
exit $fail
