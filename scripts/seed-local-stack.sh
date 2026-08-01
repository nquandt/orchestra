#!/usr/bin/env bash
#
# Deterministic principals for the local stack (spec/openspecs/local-stack.md, "Deterministic
# seeding"). Run as the `seed` compose service once the API is healthy.
#
# The baseline migration already seeds the tenant, its default team, and the Unscoped project. What
# it deliberately does NOT seed is any human: ADR-18 decision 5 makes the first principal to
# authenticate the owner of the default team, so without this script "who owns this tenant" depends
# on whoever happens to make the first request — which is exactly the non-determinism the local stack
# exists to remove.
#
# Everything here goes through the product's own paths — JIT provisioning via GET /api/me, then the
# real team-membership endpoints. Nothing is inserted directly. That is a constraint, not a style
# preference: a seeder with database access can create states the product cannot reach, and then the
# regression is verifying a fiction. The one consequence worth knowing is that this runs AFTER the
# API accepts traffic rather than before, because JIT provisioning *is* the creation path.
#
# Idempotent: re-running against a seeded database is a no-op (roles are re-asserted, not toggled).
#
set -uo pipefail

API="${API:-http://api:8080}"

# Fixed identity-provider subjects. These are what the regression script authenticates as.
OWNER_SUB=local-owner
ADMIN_SUB=local-admin
MEMBER_SUB=local-member
OUTSIDER_SUB=local-outsider

log() { echo "[seed] $*"; }
die() { echo "[seed][ERROR] $*" >&2; exit 1; }

# Authenticate as an identity-provider subject. The first call for a subject JIT-provisions it.
me() { # me <sub> <email> <name>
  curl -sS \
    -H "X-Local-Dev-Subject: $1" \
    -H "X-Local-Dev-Email: $2" \
    -H "X-Local-Dev-Name: $3" \
    "$API/api/me"
}

as_owner() { # as_owner <curl args...>
  curl -sS -H "X-Local-Dev-Subject: $OWNER_SUB" -H "Content-Type: application/json" "$@"
}

log "API=$API"

# ---------------------------------------------------------------------------
# 1. The owner authenticates FIRST. Order is the whole point: ADR-18 decision 5
#    gives the default team's ownership to whoever gets there first, and there is
#    no platform role that can appoint one afterwards (ADR-16 decision 15).
# ---------------------------------------------------------------------------
OWNER_JSON=$(me "$OWNER_SUB" owner@local.test "Local Owner")
OWNER_ID=$(echo "$OWNER_JSON" | jq -r '.principalId // empty')
[ -n "$OWNER_ID" ] || die "owner did not provision — API said: $OWNER_JSON"
log "owner   principal=$OWNER_ID"

TEAM_ID=$(echo "$OWNER_JSON" | jq -r '.teams[0].id // empty')
[ -n "$TEAM_ID" ] || die "owner is on no team — JIT default-team join did not happen"
OWNER_ROLE=$(echo "$OWNER_JSON" | jq -r '.teams[0].role // empty')
log "team    $TEAM_ID (owner role: $OWNER_ROLE)"
[ "$OWNER_ROLE" = "owner" ] || die "first principal is '$OWNER_ROLE', expected 'owner' (ADR-18 decision 5). Is this a fresh database?"

# ---------------------------------------------------------------------------
# 2. The rest authenticate, each joining the default team as a plain member.
# ---------------------------------------------------------------------------
ADMIN_ID=$(me "$ADMIN_SUB" admin@local.test "Local Admin" | jq -r '.principalId // empty')
MEMBER_ID=$(me "$MEMBER_SUB" member@local.test "Local Member" | jq -r '.principalId // empty')
OUTSIDER_ID=$(me "$OUTSIDER_SUB" outsider@local.test "Local Outsider" | jq -r '.principalId // empty')
[ -n "$ADMIN_ID" ] && [ -n "$MEMBER_ID" ] && [ -n "$OUTSIDER_ID" ] || die "a principal failed to provision"
log "admin   principal=$ADMIN_ID"
log "member  principal=$MEMBER_ID"
log "outsider principal=$OUTSIDER_ID"

# ---------------------------------------------------------------------------
# 3. Promote the admin, through the real endpoint and its real authority check.
# ---------------------------------------------------------------------------
RESP=$(as_owner -X POST -d "{\"principalId\":\"$ADMIN_ID\",\"role\":\"admin\"}" \
  "$API/api/teams/$TEAM_ID/members")
echo "$RESP" | jq -e '.role == "admin"' >/dev/null \
  || die "admin promotion failed: $RESP"
log "promoted $ADMIN_ID to admin"

# ---------------------------------------------------------------------------
# 4. Remove the outsider from the default team.
#
#    This is the control case phase 6 learned to insist on. Every "and nobody
#    else can see it" assertion is vacuous without a principal who is genuinely
#    on no team — a scope merely *claiming* no membership proves nothing,
#    because the SQL predicates run EXISTS against TeamMembers (ADR-18 dec 3).
#    JIT always joins the default team, so the only product-reachable way to get
#    a team-less principal is to authenticate and then be removed.
# ---------------------------------------------------------------------------
CODE=$(as_owner -o /tmp/rm.json -w '%{http_code}' -X DELETE \
  "$API/api/teams/$TEAM_ID/members/$OUTSIDER_ID")
case "$CODE" in
  204) log "removed $OUTSIDER_ID from the default team (team-less control case)" ;;
  404) log "outsider already off the team (idempotent re-run)" ;;
  *)   die "outsider removal returned $CODE: $(cat /tmp/rm.json)" ;;
esac

OUTSIDER_TEAMS=$(curl -sS -H "X-Local-Dev-Subject: $OUTSIDER_SUB" "$API/api/me" | jq -r '.teams | length')
[ "$OUTSIDER_TEAMS" = "0" ] \
  || die "outsider is still on $OUTSIDER_TEAMS team(s) — the control case would assert nothing"

# ---------------------------------------------------------------------------
# 5. Register the fixture repository.
#
#    The portal's "New session" picks repos from the REGISTRY (repoIds), not from a
#    free-text URL. With an empty registry the only session you can start from the
#    UI is a repo-less one, so the whole repo half of the product is unreachable by
#    hand even though the API path works. Registering it here is what makes the
#    portal walkthrough in TESTING-LOCALLY.md actually possible.
# ---------------------------------------------------------------------------
REPO_CODE=$(as_owner -o /tmp/repo.json -w '%{http_code}' -X POST \
  -d '{"url":"git://git-fixture/fixture.git","name":"fixture","defaultBranch":"main","description":"Local fixture repo served by the git-fixture container."}' \
  "$API/api/repos")
case "$REPO_CODE" in
  200|201) log "registered the fixture repo" ;;
  409)     log "fixture repo already registered (idempotent re-run)" ;;
  *)       log "WARNING: could not register the fixture repo ($REPO_CODE): $(cat /tmp/repo.json)" ;;
esac

# ---------------------------------------------------------------------------
# 6. Emit the ids the regression script reads.
# ---------------------------------------------------------------------------
cat > /tmp/seed.env <<EOF
TEAM_ID=$TEAM_ID
OWNER_ID=$OWNER_ID
ADMIN_ID=$ADMIN_ID
MEMBER_ID=$MEMBER_ID
OUTSIDER_ID=$OUTSIDER_ID
EOF

log "seed complete"
log "  team=$TEAM_ID owner=$OWNER_ID admin=$ADMIN_ID member=$MEMBER_ID outsider=$OUTSIDER_ID"
