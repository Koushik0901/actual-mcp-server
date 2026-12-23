#!/bin/sh
# Shared by the start scripts and deploy-release.sh on the ZimaOS server.
#
# The rule: a container on this server runs an image that deploy-release.sh built from a published
# release of this fork, and nothing else. The file RELEASE names the release in force. A start
# script asks release_image for the image to run, and release_image refuses unless that image
# exists and carries the release label and the git commit it was built from.
#
# This is a guard against mistakes, not against someone with root on the host, who can run any
# image by hand.

RELEASE_DIR="${RELEASE_DIR:-/DATA/AppData/actual-mcp}"
RELEASE_FILE="$RELEASE_DIR/RELEASE"
RELEASE_PREVIOUS_FILE="$RELEASE_DIR/RELEASE.previous"
RELEASE_LOG="$RELEASE_DIR/releases.log"
IMAGE_REPO="actual-mcp-server"
RELEASE_LABEL="dev.koushik.release"
REVISION_LABEL="org.opencontainers.image.revision"

# The legacy builder and an empty client config keep the permission warning for /DATA/.docker quiet.
export DOCKER_BUILDKIT=0
export DOCKER_CONFIG="${DOCKER_CONFIG:-/tmp/docker-config-$(id -u)}"
mkdir -p "$DOCKER_CONFIG"

# fork-v<upstream major>.<minor>.<patch>-<release number>, for example fork-v0.42.1-3
is_release_tag() {
  printf '%s' "$1" | grep -Eq '^fork-v[0-9]+\.[0-9]+\.[0-9]+-[0-9]+$'
}

image_label() {
  docker image inspect -f "{{index .Config.Labels \"$2\"}}" "$1" 2>/dev/null
}

# Prints the image name for release $1 when that image is a real release image, else says why not.
verify_release_image() {
  _tag="$1"
  is_release_tag "$_tag" || { echo "'$_tag' is not a release tag (fork-vX.Y.Z-N)." >&2; return 1; }
  _image="$IMAGE_REPO:release-$_tag"
  docker image inspect "$_image" >/dev/null 2>&1 || { echo "Image $_image does not exist. Deploy the release with deploy-release.sh $_tag." >&2; return 1; }
  [ "$(image_label "$_image" "$RELEASE_LABEL")" = "$_tag" ] || { echo "Image $_image does not carry the release label $_tag." >&2; return 1; }
  image_label "$_image" "$REVISION_LABEL" | grep -Eq '^[0-9a-f]{40}$' || { echo "Image $_image has no git commit label." >&2; return 1; }
  printf '%s\n' "$_image"
}

# The tag in force, or an error when there is none.
current_release() {
  [ -f "$RELEASE_FILE" ] || { echo "No release is installed ($RELEASE_FILE is missing). Run deploy-release.sh <tag>." >&2; return 1; }
  _tag=$(head -n 1 "$RELEASE_FILE" | tr -d ' \r\n')
  is_release_tag "$_tag" || { echo "$RELEASE_FILE does not hold a release tag." >&2; return 1; }
  printf '%s\n' "$_tag"
}

# The image a start script must run.
release_image() {
  _cur=$(current_release) || return 1
  verify_release_image "$_cur"
}
