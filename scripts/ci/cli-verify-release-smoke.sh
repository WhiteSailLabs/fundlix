#!/usr/bin/env bash
set -euo pipefail
umask 077
[[ $# == 1 ]] || { echo 'Usage: cli-verify-release-smoke.sh VERIFIED_RELEASE_ASSETS' >&2; exit 2; }
repo=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd -P)
assets=$(realpath -- "$1")
work=$(mktemp -d -- "$PWD/.fundlix-verify-test.XXXXXXXX")
trap 'rm -rf -- "$work"' EXIT
mkdir -- "$work/user-home" "$work/stubs" "$work/tmp" "$work/synthetic" "$work/fixture-assets" "$work/corrupt"
asset=fundlix-linux-x64.tar.gz
version=v$(tar -xOzf "$assets/$asset" release.receipt | sed -n 's/^version=//p')
(cd "$assets" && sha256sum --check SHA256SUMS)
sha256sum -- "$assets/$asset" "$assets/SHA256SUMS" > "$work/input.before"
cat > "$work/stubs/node" <<'NODE'
#!/usr/bin/env bash
: > "$NODE_LOG"
exit 1
NODE
cat > "$work/stubs/curl" <<'CURL'
#!/usr/bin/env bash
set -euo pipefail
url=${!#}
printf '%s\n' "$url" >> "$CURL_LOG"
while (( $# )); do
  if [[ "$1" == --output ]]; then cp -- "$MOCK_ASSETS/${url##*/}" "$2"; exit 0; fi
  shift
done
exit 2
CURL
chmod u+x -- "$work/stubs/"*
with_entry() {
  env -i PATH="$work/stubs:$PATH" HOME="$work/user-home" XDG_DATA_HOME="$work/user-home/data" TMPDIR="$work/tmp" \
    NODE_LOG="$work/node-called" CURL_LOG="$work/curl-called" MOCK_ASSETS="$assets" \
    bash "$repo/install.sh" "$@"
}
must_fail() {
  local message=$1
  shift
  if with_entry "$@" > "$work/failure.stdout" 2> "$work/failure.stderr"; then
    echo 'Expected installer to stop.' >&2
    exit 1
  fi
  test ! -s "$work/failure.stdout"
  grep -Fq "$message" "$work/failure.stderr"
}
verify() { with_entry --verify-only --version "$version" "$@"; }
expect_digest="Verified Fundlix $version linux/x64 SHA-256 $(cut -d ' ' -f 1 "$assets/SHA256SUMS")"
test "$(verify --from-local "$assets")" = "$expect_digest"
test ! -e "$work/node-called"
test ! -e "$work/curl-called"
test ! -e "$work/user-home/data"
test -z "$(ls -A -- "$work/tmp")"
# A pre-existing destination is irrelevant to verification; retain it byte for byte.
mkdir -p -- "$work/user-home/data/fundlix/$version"
printf 'existing installation\n' > "$work/user-home/data/fundlix/$version/sentinel"
test "$(verify)" = "$expect_digest"
printf '%s\n' "https://github.com/hpoenixf/fundlix/releases/download/$version/SHA256SUMS" \
  "https://github.com/hpoenixf/fundlix/releases/download/$version/$asset" | cmp - "$work/curl-called"
cmp <(printf 'existing installation\n') "$work/user-home/data/fundlix/$version/sentinel"
test -z "$(find "$work/user-home/data/fundlix" -maxdepth 1 -name '.fundlix-*' -print)"
must_fail 'Verification does not accept an install prefix.' --version "$version" --verify-only --prefix "$work/do-not-create"
must_fail 'Specify verification mode once.' --version "$version" --verify-only --verify-only
must_fail 'Set an exact release tag' --verify-only --version latest
test ! -e "$work/do-not-create"
cp -- "$assets/$asset" "$work/corrupt/$asset"
printf '%064d  %s\n' 0 "$asset" > "$work/corrupt/SHA256SUMS"
must_fail 'SHA-256 mismatch' --version "$version" --verify-only --from-local "$work/corrupt"
must_fail 'Bundle receipt does not match' --version v999.999.999 --verify-only --from-local "$assets"

# A matching sidecar alone does not establish an installable CLI. Rebuild a
# tiny deterministic-shape synthetic archive deliberately missing one entry.
fixture="$work/synthetic"
mkdir -p "$fixture/dist/src/agent" "$fixture/dist/src/finance" "$fixture/node_modules"
: > "$fixture/dist/src/agent/cli.mjs"
: > "$fixture/dist/src/finance/cashfloor-cli.mts"
tar -xOzf "$assets/$asset" release.receipt > "$fixture/release.receipt"
tar -czf "$work/fixture-assets/$asset" -C "$fixture" dist node_modules release.receipt
(cd "$work/fixture-assets" && sha256sum -- "$asset" > SHA256SUMS)
must_fail 'CLI entry or release receipt is missing or duplicated.' --version "$version" --verify-only --from-local "$work/fixture-assets"
test ! -e "$work/node-called"
test -z "$(ls -A -- "$work/tmp")"
sha256sum --check "$work/input.before"
printf '%s\n' 'Verified archive without Node or installation; exact HTTPS paths simulated; checksum/receipt/entry/args failures refused and inputs untouched.'
