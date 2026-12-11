#!/bin/sh
# Deploy a published release of this fork to the two MCP containers on the ZimaOS server.
#
#   sh deploy-release.sh <tag>     build and deploy release <tag> (for example fork-v0.42.1-1)
#   sh deploy-release.sh --rollback  go back to the release that was in force before the last deploy
#   sh deploy-release.sh --status    show what is running
#
# <tag> must be a published GitHub release of the fork whose release workflow passed its checks.
# Before anything is built the script confirms that
#   - the tag has the form fork-vX.Y.Z-N and a published (not draft, not pre-release) release exists,
#   - the tag is an annotated tag and points at the commit the release page names,
#   - the checked out commit is exactly that commit.
# The image is built from that checkout only, labelled with the tag and the commit, and the start
# scripts refuse any image without those labels (release-lib.sh). If either container is not
# healthy after the switch, the previous state is restored.
set -eu

HERE=$(cd "$(dirname "$0")" && pwd)
RELEASE_DIR="${RELEASE_DIR:-$HERE}"
export RELEASE_DIR
. "$HERE/release-lib.sh"

REPO="${RELEASE_REPO:-Koushik0901/actual-mcp-server}"
API="https://api.github.com/repos/$REPO"
GIT_URL="https://github.com/$REPO.git"
KEEP_IMAGES=3
HEALTH_WAIT_SECONDS=150

say() { printf '%s\n' "$*"; }
die() { printf 'ERROR: %s\n' "$*" >&2; exit 1; }
log_line() { printf '%s %s\n' "$(date '+%Y-%m-%dT%H:%M:%S%z')" "$*" >>"$RELEASE_LOG"; }

lock() {
  exec 9>"$RELEASE_DIR/.deploy.lock"
  flock -n 9 || die "another deploy is running"
}

# Wait until both containers report healthy, or fail after HEALTH_WAIT_SECONDS.
wait_healthy() {
  _waited=0
  while [ "$_waited" -lt "$HEALTH_WAIT_SECONDS" ]; do
    _ok=1
    for _c in actual-mcp actual-mcp-openbot; do
      _s=$(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' "$_c" 2>/dev/null || echo missing)
      [ "$_s" = healthy ] || _ok=0
    done
    [ "$_ok" = 1 ] && return 0
    sleep 5
    _waited=$((_waited + 5))
  done
  return 1
}

start_both() {
  sh "$RELEASE_DIR/start-actual-mcp.sh" >/dev/null && sh "$RELEASE_DIR/start-openbot-mcp.sh" >/dev/null
}

running_image_ok() {
  _want=$(docker image inspect -f '{{.Id}}' "$1")
  for _c in actual-mcp actual-mcp-openbot; do
    [ "$(docker inspect -f '{{.Image}}' "$_c" 2>/dev/null)" = "$_want" ] || return 1
  done
}

status() {
  if _cur=$(current_release 2>/dev/null); then
    say "Release in force : $_cur"
    say "Commit           : $(image_label "$IMAGE_REPO:release-$_cur" "$REVISION_LABEL")"
  else
    say "Release in force : none (the containers were not started from a release)"
  fi
  if [ -f "$RELEASE_PREVIOUS_FILE" ]; then say "Rollback target  : $(head -n 1 "$RELEASE_PREVIOUS_FILE")"; else say "Rollback target  : none"; fi
  for _c in actual-mcp actual-mcp-openbot; do
    _img=$(docker inspect -f '{{.Config.Image}}' "$_c" 2>/dev/null || echo "not running")
    _rel=$(image_label "$_img" "$RELEASE_LABEL" 2>/dev/null || true)
    say "$_c: image $_img, release label '${_rel:-none}', $(docker inspect -f '{{.State.Status}}' "$_c" 2>/dev/null || echo missing)"
  done
  [ -f "$RELEASE_LOG" ] && { say "Recent deploys:"; tail -n 5 "$RELEASE_LOG" | sed 's/^/  /'; }
  return 0
}

switch_to() {
  # $1 = tag to put in force. Records the old one as the rollback target.
  _new="$1"
  verify_release_image "$_new" >/dev/null || return 1
  _old=""
  [ -f "$RELEASE_FILE" ] && _old=$(head -n 1 "$RELEASE_FILE" | tr -d ' \r\n')
  if [ -n "$_old" ] && [ "$_old" != "$_new" ]; then printf '%s\n' "$_old" >"$RELEASE_PREVIOUS_FILE.tmp" && mv "$RELEASE_PREVIOUS_FILE.tmp" "$RELEASE_PREVIOUS_FILE"; fi
  printf '%s\n' "$_new" >"$RELEASE_FILE.tmp" && mv "$RELEASE_FILE.tmp" "$RELEASE_FILE"
  start_both || return 1
  wait_healthy || return 1
  running_image_ok "$IMAGE_REPO:release-$_new" || return 1
}

restore_previous_state() {
  # Called after a failed switch: put back the scripts and the RELEASE file as they were.
  say "Restoring the previous state ..."
  if [ -d "$RELEASE_DIR/scripts.prev" ]; then
    for _f in "$RELEASE_DIR"/scripts.prev/*; do [ -f "$_f" ] && cp "$_f" "$RELEASE_DIR/.restore.tmp" && mv "$RELEASE_DIR/.restore.tmp" "$RELEASE_DIR/$(basename "$_f")"; done
  fi
  if [ -n "${PRIOR_RELEASE:-}" ]; then
    printf '%s\n' "$PRIOR_RELEASE" >"$RELEASE_FILE"
  else
    rm -f "$RELEASE_FILE"
  fi
  if [ -n "${PRIOR_PREVIOUS:-}" ]; then printf '%s\n' "$PRIOR_PREVIOUS" >"$RELEASE_PREVIOUS_FILE"; else rm -f "$RELEASE_PREVIOUS_FILE"; fi
  if start_both && wait_healthy; then say "Previous state restored and healthy."; else say "WARNING: the previous state did not come back healthy. Check: sh $0 --status"; fi
}

prune_images() {
  _keep=""
  [ -f "$RELEASE_FILE" ] && _keep="$_keep $(head -n 1 "$RELEASE_FILE" | tr -d ' \r\n')"
  [ -f "$RELEASE_PREVIOUS_FILE" ] && _keep="$_keep $(head -n 1 "$RELEASE_PREVIOUS_FILE" | tr -d ' \r\n')"
  _n=0
  for _img in $(docker images "$IMAGE_REPO" --format '{{.Tag}}' | grep '^release-fork-v' | sort -t- -k3 -V -r); do
    _tag=${_img#release-}
    _n=$((_n + 1))
    case " $_keep " in *" $_tag "*) continue ;; esac
    [ "$_n" -gt "$KEEP_IMAGES" ] && docker rmi "$IMAGE_REPO:$_img" >/dev/null 2>&1 || true
  done
}

deploy() {
  TAG="$1"
  is_release_tag "$TAG" || die "'$TAG' is not a release tag. Expected fork-vX.Y.Z-N, for example fork-v0.42.1-1. A branch, a commit or a plain version is never deployed."

  say "Checking the release page for $TAG ..."
  _rel=$(curl -fsS --max-time 30 -H 'Accept: application/vnd.github+json' "$API/releases/tags/$TAG") || die "no published release named $TAG on $REPO"
  [ "$(printf '%s' "$_rel" | jq -r '.tag_name')" = "$TAG" ] || die "the release page does not name $TAG"
  [ "$(printf '%s' "$_rel" | jq -r '.draft')" = false ] || die "$TAG is a draft release"
  [ "$(printf '%s' "$_rel" | jq -r '.prerelease')" = false ] || die "$TAG is a pre-release"
  _page_sha=$(printf '%s' "$_rel" | jq -r '.body // ""' | tr -d '\r' | sed -n 's/^Commit: \([0-9a-f]\{40\}\)$/\1/p' | head -n 1)
  [ -n "$_page_sha" ] || die "the release page of $TAG does not state the commit it was tested at (a 'Commit: <40 hex>' line). It was not made by the release workflow."

  say "Checking the tag ..."
  _refs=$(git ls-remote "$GIT_URL" "refs/tags/$TAG" "refs/tags/$TAG^{}") || die "cannot read tags from $GIT_URL"
  _tag_sha=$(printf '%s\n' "$_refs" | awk -v r="refs/tags/$TAG" '$2==r {print $1}')
  _commit_sha=$(printf '%s\n' "$_refs" | awk -v r="refs/tags/$TAG^{}" '$2==r {print $1}')
  [ -n "$_tag_sha" ] && [ -n "$_commit_sha" ] || die "$TAG is not an annotated tag"
  [ "$_commit_sha" = "$_page_sha" ] || die "the tag $TAG points at $_commit_sha but its release was tested at $_page_sha. The tag was moved."

  WORK=$(mktemp -d "$RELEASE_DIR/.deploy.XXXXXX")
  trap 'rm -rf "$WORK"' EXIT
  say "Fetching $TAG ..."
  git clone -q --depth 1 --branch "$TAG" "$GIT_URL" "$WORK/src" || die "cannot clone $TAG"
  [ "$(git -C "$WORK/src" rev-parse HEAD)" = "$_commit_sha" ] || die "the checkout is not at $_commit_sha"
  [ -z "$(git -C "$WORK/src" status --porcelain)" ] || die "the checkout is not clean"
  [ -f "$WORK/src/deploy/zimaos/release-lib.sh" ] && [ -f "$WORK/src/deploy/zimaos/start-actual-mcp.sh" ] && [ -f "$WORK/src/deploy/zimaos/start-openbot-mcp.sh" ] || die "$TAG does not contain the deploy scripts"

  _image="$IMAGE_REPO:release-$TAG"
  if verify_release_image "$TAG" >/dev/null 2>&1 && [ "$(image_label "$_image" "$REVISION_LABEL")" = "$_commit_sha" ]; then
    say "Image $_image is already built from this commit."
  else
    say "Building $_image (a few minutes) ..."
    docker build \
      --label "$RELEASE_LABEL=$TAG" \
      --label "$REVISION_LABEL=$_commit_sha" \
      --label "org.opencontainers.image.source=https://github.com/$REPO" \
      -t "$_image" "$WORK/src" >"$WORK/build.log" 2>&1 || { tail -n 25 "$WORK/build.log" >&2; die "the image build failed; nothing was changed"; }
    docker run --rm --entrypoint sh "$_image" -c 'test -f dist/src/index.js' || die "the built image has no server; nothing was changed"
  fi

  PRIOR_RELEASE=""; [ -f "$RELEASE_FILE" ] && PRIOR_RELEASE=$(head -n 1 "$RELEASE_FILE" | tr -d ' \r\n')
  PRIOR_PREVIOUS=""; [ -f "$RELEASE_PREVIOUS_FILE" ] && PRIOR_PREVIOUS=$(head -n 1 "$RELEASE_PREVIOUS_FILE" | tr -d ' \r\n')

  say "Installing the scripts from $TAG ..."
  rm -rf "$RELEASE_DIR/scripts.prev" && mkdir -p "$RELEASE_DIR/scripts.prev"
  for _pair in release-lib.sh:release-lib.sh start-actual-mcp.sh:start-actual-mcp.sh start-openbot-mcp.sh:start-openbot-mcp.sh mcptest.sh:mcptest.sh deploy-release.sh:deploy-release.sh; do
    _src=${_pair%%:*}; _dst=${_pair##*:}
    [ -f "$WORK/src/deploy/zimaos/$_src" ] || continue
    [ -f "$RELEASE_DIR/$_dst" ] && cp "$RELEASE_DIR/$_dst" "$RELEASE_DIR/scripts.prev/$_dst"
    cp "$WORK/src/deploy/zimaos/$_src" "$RELEASE_DIR/.install.tmp" && mv "$RELEASE_DIR/.install.tmp" "$RELEASE_DIR/$_dst"
  done
  # A start script from before releases existed (start.sh, start-openbot.sh) must not be used again by hand.
  for _old in start.sh start-openbot.sh; do
    [ -f "$RELEASE_DIR/$_old" ] && { cp "$RELEASE_DIR/$_old" "$RELEASE_DIR/scripts.prev/$_old"; rm -f "$RELEASE_DIR/$_old"; }
  done

  say "Switching to $TAG ..."
  if ! switch_to "$TAG"; then
    log_line "FAILED $TAG $_commit_sha"
    restore_previous_state_legacy_aware
    die "the deploy of $TAG failed and was rolled back"
  fi
  log_line "deployed $TAG $_commit_sha"
  prune_images
  say "Deployed $TAG (commit $_commit_sha). Both containers are healthy."
  say "Smoke test: sh $RELEASE_DIR/mcptest.sh 3600"
}

# On a failed first deploy the earlier scripts are the pre-release start.sh and start-openbot.sh,
# which name their image directly, so they are put back for the restore and the new ones removed.
restore_previous_state_legacy_aware() {
  if [ -z "${PRIOR_RELEASE:-}" ] && [ -f "$RELEASE_DIR/scripts.prev/start.sh" ]; then
    say "Restoring the pre-release start scripts ..."
    for _f in start.sh start-openbot.sh; do [ -f "$RELEASE_DIR/scripts.prev/$_f" ] && cp "$RELEASE_DIR/scripts.prev/$_f" "$RELEASE_DIR/$_f"; done
    rm -f "$RELEASE_FILE" "$RELEASE_PREVIOUS_FILE"
    if sh "$RELEASE_DIR/start.sh" >/dev/null && sh "$RELEASE_DIR/start-openbot.sh" >/dev/null && wait_healthy; then say "Previous containers are back and healthy."; else say "WARNING: the previous containers did not come back healthy."; fi
    return 0
  fi
  restore_previous_state
}

rollback() {
  [ -f "$RELEASE_PREVIOUS_FILE" ] || die "no earlier release to go back to"
  _target=$(head -n 1 "$RELEASE_PREVIOUS_FILE" | tr -d ' \r\n')
  verify_release_image "$_target" >/dev/null || die "the image of $_target is gone; deploy it again with deploy-release.sh $_target"
  _cur=$(current_release 2>/dev/null || echo "")
  say "Rolling back from ${_cur:-none} to $_target ..."
  if switch_to "$_target"; then
    [ -n "$_cur" ] && printf '%s\n' "$_cur" >"$RELEASE_PREVIOUS_FILE"
    log_line "rollback $_cur -> $_target"
    say "Now running $_target."
  else
    log_line "FAILED rollback to $_target"
    die "the rollback to $_target did not come up healthy; check: sh $0 --status"
  fi
}

case "${1:-}" in
  --status) status ;;
  --rollback) lock; rollback ;;
  fork-v*) lock; deploy "$1" ;;
  *) die "usage: sh $0 <tag> | --rollback | --status   (tag form: fork-vX.Y.Z-N)" ;;
esac
