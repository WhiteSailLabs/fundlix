#!/bin/sh
# Run only after verifying the downloaded kit against the independent release checksum.
set -eu
cd "$(dirname "$0")"
fail() { printf '%s\n' "$1" >&2; exit 1; }
case ${1:-up} in up|down|verify) action=${1:-up} ;; *) fail 'usage: sh preview.sh [verify|up|down]' ;; esac
[ "$#" -le 1 ] || fail 'Unexpected argument'
[ ! -L scripts ] && [ ! -L scripts/compose ] && [ ! -L scripts/deploy ] || fail 'Linked directory'
for item in compose.yaml compose.preview.yaml scripts/compose/init-postgres.sh scripts/deploy/postgres-runtime.sql preview.env version.txt preview.sh SHA256SUMS; do
  [ -f "$item" ] && [ ! -L "$item" ] || fail "Missing or linked file: $item"
done
expected='compose.yaml compose.preview.yaml scripts/compose/init-postgres.sh scripts/deploy/postgres-runtime.sql preview.env version.txt preview.sh'
[ "$(awk '{printf "%s%s", (NR>1 ? " " : ""), $2}' SHA256SUMS)" = "$expected" ] || fail 'Incomplete checksum list'
if command -v sha256sum >/dev/null; then sha256sum -c SHA256SUMS; else shasum -a 256 -c SHA256SUMS; fi
tag=$(sed -n 1p version.txt)
revision=$(sed -n 2p version.txt)
[ "$(sed -n 3p version.txt)" = linux/amd64 ] || fail 'Unsupported platform'
printf '%s\n' "$tag" | grep -Eq '^v[0-9]+\.[0-9]+\.[0-9]+$' || fail 'Invalid version'
printf '%s\n' "$revision" | grep -Eq '^[0-9a-f]{40}$' || fail 'Invalid revision'
[ "$(wc -l < preview.env)" -eq 1 ] || fail 'Invalid preview.env'
grep -Eq '^FUNDLIX_PREVIEW_IMAGE=(ghcr\.io/hpoenixf|127\.0\.0\.1:[0-9]{1,5})/fundlix-workspace@sha256:[0-9a-f]{64}$' preview.env || fail 'Expected immutable image'
FUNDLIX_PREVIEW_IMAGE=$(cut -d= -f2 preview.env)
export FUNDLIX_PREVIEW_IMAGE
unset COMPOSE_FILE COMPOSE_PROFILES COMPOSE_ENV_FILES COMPOSE_PROJECT_NAME DOCKER_DEFAULT_PLATFORM
[ -z "${DOCKER_HOST:-}" ] || fail 'Unset DOCKER_HOST and select a local context'
endpoint=$(docker context inspect --format '{{.Endpoints.docker.Host}}')
case "$endpoint" in unix:///*) ;; *) fail 'Use a local Docker socket' ;; esac
[ "$(docker version --format '{{.Server.Version}}' | cut -d. -f1)" -ge 28 ] || fail 'Docker Engine 28+ required'
compose() {
  docker compose -p "fundlix-preview-$(printf %.12s "$revision")" --env-file preview.env -f compose.yaml -f compose.preview.yaml "$@"
}
if [ "$action" = down ]; then compose down; exit; fi
anon=$(mktemp -d)
trap 'rmdir "$anon" 2>/dev/null || true' EXIT
docker --config "$anon" --host "$endpoint" pull --platform linux/amd64 "$FUNDLIX_PREVIEW_IMAGE"
identity=$(docker image inspect --format '{{.Os}}/{{.Architecture}} {{.Config.User}} {{index .Config.Labels "org.opencontainers.image.source"}} {{index .Config.Labels "org.opencontainers.image.version"}} {{index .Config.Labels "org.opencontainers.image.revision"}}' "$FUNDLIX_PREVIEW_IMAGE")
[ "$identity" = "linux/amd64 node https://github.com/hpoenixf/fundlix ${tag#v} $revision" ] || fail 'Unexpected platform, user or source'
image_id=$(docker image inspect --format '{{.Id}}' "$FUNDLIX_PREVIEW_IMAGE")
[ "$action" = up ] || exit 0
compose up --no-build --wait --wait-timeout 90
[ "$(docker inspect --format '{{.Image}}' "$(compose ps -q workspace)")" = "$image_id" ] || fail 'Running image differs'
printf '%s\n' "$tag $revision $image_id http://127.0.0.1:19876"
