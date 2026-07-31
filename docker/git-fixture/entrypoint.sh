#!/bin/sh
#
# A tiny git server holding one fixture repository, so the local stack can exercise the full job
# lifecycle — clone, branch, commit, push — with no network and no credentials.
#
# git:// is deliberate. It is unauthenticated, which is exactly wrong for the internet and exactly
# right here: the credential path (PATs, the per-URL credential helper) is a production concern the
# local stack does not attempt to prove, and pretending otherwise with a fake PAT would test the
# fake. The divergence is recorded in spec/openspecs/local-stack.md.
#
set -eu

# `git daemon` lives in a separate Alpine package and is NOT in the alpine/git image.
# Without this the container starts, serves nothing, and exits with
# "git: 'daemon' is not a git command" — which reads like a broken script rather than a missing package.
command -v git-daemon >/dev/null 2>&1 || apk add --no-cache git-daemon >/dev/null

REPO_DIR=/srv/git/fixture.git
WORK=/tmp/fixture

if [ ! -d "$REPO_DIR" ]; then
  echo "[git-fixture] creating $REPO_DIR"
  mkdir -p /srv/git
  git init --bare --initial-branch=main "$REPO_DIR"

  # Seed one commit so `git clone` yields a checkout with a real HEAD. An empty bare repo clones
  # successfully and then fails at the first branch operation, which is a confusing way to discover
  # the fixture is empty.
  rm -rf "$WORK"
  mkdir -p "$WORK"
  cd "$WORK"
  git init --initial-branch=main .
  git config user.email fixture@local.test
  git config user.name "Orchestra Fixture"

  cat > README.md <<'EOF'
# Orchestra local fixture repository

Served by the `git-fixture` compose service for `scripts/verify-local-stack.sh`.
Disposable: recreated whenever the stack is torn down with `compose down -v`.
EOF

  cat > hello.txt <<'EOF'
hello
EOF

  git add -A
  git commit -q -m "Fixture repository baseline"
  git push -q "$REPO_DIR" main
  cd /
  rm -rf "$WORK"
fi

# --enable=receive-pack: the agent pushes a work branch back, which is half of what the lifecycle
# regression is checking.
echo "[git-fixture] serving $REPO_DIR on git://git-fixture/fixture.git"
exec git daemon \
  --verbose \
  --reuseaddr \
  --listen=0.0.0.0 \
  --port=9418 \
  --base-path=/srv/git \
  --export-all \
  --enable=receive-pack
