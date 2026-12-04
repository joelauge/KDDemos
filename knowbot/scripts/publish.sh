#!/usr/bin/env bash
# One command to ship KnowBot: publishes the knowbot/ folder of a kddemos checkout (branch knowbot) to
# Recourse-Software-Inc/knowbot main, then waits until everything it set off is live:
#   - the site (GitHub Pages: the Studio at https://knowbot.knowdrive.ai/)
#   - the API (Cloudflare: https://agent.knowbot.app), confirmed by GET /api/version naming the published commit
#   - the Shopify app's config and extensions (deploy-shopify-app.yml), when the push changed them
#
#   knowbot/scripts/publish.sh            from anywhere inside the kddemos checkout
#   PUBLISH_TRAILER="Co-Authored-By: …"   optional lines appended to the two commits it makes
#   PUBLISH_NO_WAIT=1                     push and stop (do not wait for the deploys)
#
# Needs: git, node, gh (logged in, for the Actions API) and curl. It refuses to run when the knowbot branch is dirty or
# not equal to origin/knowbot, and when server/hmauth.mjs is present (that file belongs to unpublished work).
# No force-push: the published commit merges Recourse main with "-s ours", so main only moves forward.
set -euo pipefail

TARGET=https://github.com/Recourse-Software-Inc/knowbot
REPO=Recourse-Software-Inc/knowbot
API=https://agent.knowbot.app
SITE=https://knowbot.knowdrive.ai/

say() { printf '%s\n' "$*"; }
die() { printf 'publish: %s\n' "$*" >&2; exit 1; }

ROOT=$(git rev-parse --show-toplevel 2>/dev/null) || die "run it inside the kddemos checkout"
cd "$ROOT"
test -d knowbot || die "no knowbot/ folder here ($ROOT)"
[ "$(git rev-parse --abbrev-ref HEAD)" = knowbot ] || die "check out the knowbot branch first"
git fetch -q origin knowbot
[ -z "$(git status --porcelain)" ] || die "the working tree has changes; commit or stash them"
[ "$(git rev-parse knowbot)" = "$(git rev-parse origin/knowbot)" ] || die "knowbot is not equal to origin/knowbot; push or pull first"

SHA=$(git rev-parse --short=7 knowbot)
say "Splitting knowbot/ at ${SHA}…"
SPLIT=$(git subtree split --prefix=knowbot knowbot 2>/dev/null)
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT
git init -q "$WORK"
git -C "$WORK" fetch -q "$ROOT" "$SPLIT"
git -C "$WORK" fetch -q "$TARGET" main
REMOTE=$(git -C "$WORK" rev-parse FETCH_HEAD)
git -C "$WORK" checkout -q --detach "$SPLIT"
[ ! -f "$WORK/server/hmauth.mjs" ] || die "server/hmauth.mjs is in the tree: that work must not be published"
NAME=$(git log -1 --format=%an); MAIL=$(git log -1 --format=%ae)
msg() { if [ -n "${PUBLISH_TRAILER:-}" ]; then printf '%s\n\n%s\n' "$1" "$PUBLISH_TRAILER"; else printf '%s\n' "$1"; fi; }
( cd "$WORK" && node scripts/stamp-assets.mjs "$SHA" >/dev/null )
git -C "$WORK" add -A .
git -C "$WORK" -c user.name="$NAME" -c user.email="$MAIL" commit -q -m "$(msg 'Stamp assets (published copy only)')"
git -C "$WORK" -c user.name="$NAME" -c user.email="$MAIL" merge -q -s ours "$REMOTE" -m "$(msg 'Merge Recourse main')"
HEAD_SHA=$(git -C "$WORK" rev-parse HEAD)
git -C "$WORK" push -q "$TARGET" HEAD:refs/heads/main
say "Published $SHA as ${HEAD_SHA:0:7} on $REPO main."
[ -z "${PUBLISH_NO_WAIT:-}" ] || exit 0

# the workflow runs of one commit (listing recent runs and filtering: the head_sha query parameter can miss them)
runs_for() { gh api "repos/$REPO/actions/runs?per_page=30" --jq "[.workflow_runs[] | select(.head_sha == \"$1\") | \"\(.name)=\(.status)/\(.conclusion // \"\")\"] | join(\"\n\")"; }

# 1. the workflow runs this push set off (Tests, Pages, the API and, when its files changed, the Shopify app)
say "Waiting for the deploy jobs…"
sleep 20
for _ in $(seq 1 90); do
  RUNS=$(runs_for "$HEAD_SHA")
  if [ -n "$RUNS" ] && ! grep -qE '=(queued|in_progress|waiting|pending|requested)/' <<<"$RUNS"; then break; fi
  sleep 20
done
say "$RUNS"
FAILED=$(grep -vE '=completed/(success|skipped)$' <<<"$RUNS" || true)
[ -z "$FAILED" ] || die "a deploy job did not succeed:
$FAILED"

# 2. the site serves the new stamp
site_live() { local page; page=$(curl -fsS "$SITE" 2>/dev/null || true); [[ "$page" == *"app.js?v=$SHA"* ]]; }
for _ in $(seq 1 30); do site_live && break; sleep 10; done
site_live && say "Site: live ($SHA)." || say "Site: not showing $SHA yet (Pages can lag a few minutes)."

# 3. the API container runs the published commit (a restart waits while imports or calls are running)
if grep -q '^Deploy KnowBot API' <<<"$RUNS"; then
  for _ in $(seq 1 90); do
    B=$(curl -fsS "$API/api/version" 2>/dev/null | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{process.stdout.write(JSON.parse(s).build||"")}catch{}})' || true)
    [ "$B" = "$HEAD_SHA" ] && break
    sleep 20
  done
  [ "$B" = "$HEAD_SHA" ] && say "API: live (${HEAD_SHA:0:7})." || say "API: still on ${B:-an older build} after 30 minutes; the new container starts once running work finishes."
else
  say "API: unchanged by this push."
fi
# 4. the Shopify app: its deploy step ran (the job skips with a warning while the automation token is not set)
SID=$(gh api "repos/$REPO/actions/runs?per_page=30" --jq ".workflow_runs[] | select(.head_sha == \"$HEAD_SHA\" and .name == \"Deploy KnowBot Shopify app\") | .id" | head -n 1)
if [ -z "$SID" ]; then say "Shopify app: unchanged by this push."
else
  STEP=$(gh api "repos/$REPO/actions/runs/$SID/jobs" --jq '.jobs[0].steps[] | select(.name == "Deploy and release a new app version") | .conclusion')
  [ "$STEP" = success ] && say "Shopify app: new version released." || say "Shopify app: not deployed (SHOPIFY_APP_AUTOMATION_TOKEN is not set on $REPO)."
fi
