#!/usr/bin/env bash
set -euo pipefail
umask 077
[[ $# == 1 ]] || { echo 'Usage: cli-installed-identity-smoke.sh VERIFIED_RELEASE_ASSETS' >&2; exit 2; }
repo=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd -P)
assets=$(realpath -- "$1")
work=$(mktemp -d -- "$PWD/.fundlix-installed-identity.XXXXXXXX")
trap 'rm -rf -- "$work"' EXIT
mkdir -- "$work/user-home" "$work/synthetic" "$work/fixture-assets" "$work/stubs" "$work/tmp"
asset=fundlix-linux-x64.tar.gz
(cd "$assets" && sha256sum --check SHA256SUMS)
tar -xOzf "$assets/$asset" release.receipt > "$work/real.receipt"
version=$(sed -n 's/^version=//p' "$work/real.receipt")

# A second disposable archive is synthetic. Its CLI placeholders are never run.
fixture="$work/synthetic"
mkdir -p -- "$fixture/dist/src/agent" "$fixture/dist/src/finance" "$fixture/node_modules"
touch "$fixture/dist/src/agent/cli.mjs" "$fixture/dist/src/research-cli.mjs" "$fixture/dist/src/finance/cashfloor-cli.mts"
alternate_version=9.12.1
[[ "$alternate_version" != "$version" ]] || alternate_version=9.12.2
sed -e "s/^version=.*/version=$alternate_version/" \
    -e 's/^commit=.*/commit=1111111111111111111111111111111111111111/' \
    -e 's/^tree=.*/tree=2222222222222222222222222222222222222222/' \
    "$work/real.receipt" > "$fixture/release.receipt"
tar -czf "$work/fixture-assets/$asset" -C "$fixture" dist node_modules release.receipt
(cd "$work/fixture-assets" && sha256sum -- "$asset" > SHA256SUMS)
install_fixture() {
  env -i PATH="$PATH" HOME="$work/user-home" TMPDIR="$work/tmp" \
    bash "$repo/install.sh" --version "v$1" --prefix "$work/installed" --from-local "$2" > /dev/null
}
install_fixture "$version" "$assets"
install_fixture "$alternate_version" "$work/fixture-assets"
one="$work/installed/v$version"
two="$work/installed/v$alternate_version"

# Reading identity must not look at a different launcher, run Node or fetch.
for command in node curl; do
  cat > "$work/stubs/$command" <<'STUB'
#!/usr/bin/env bash
printf called > "$FORBIDDEN_LOG"
exit 1
STUB
  chmod u+x -- "$work/stubs/$command"
done
info() {
  local launcher=$1
  shift
  env -i PATH="$work/stubs:$PATH" HOME="$work/user-home" TMPDIR="$work/tmp" \
    FORBIDDEN_LOG="$work/forbidden-called" "$launcher" "$@"
}
expected() {
  local receipt=$1 manifest=$2
  printf '{"schema":"fundlix-installed-release@1","version":"%s","commit":"%s","tree":"%s","archiveSha256":"%s"}\n' \
    "$(sed -n 's/^version=//p' "$receipt")" "$(sed -n 's/^commit=//p' "$receipt")" \
    "$(sed -n 's/^tree=//p' "$receipt")" "$(cut -d ' ' -f 1 "$manifest")"
}
check_identity() {
  local path=$1 receipt=$2 manifest=$3
  sha256sum -- "$path/release.receipt" "$path/install.sha256" "$path/bin/fundlix" > "$work/unchanged"
  info "$path/bin/fundlix" --release-info --json | cmp - <(expected "$receipt" "$manifest")
  sha256sum --quiet --check "$work/unchanged"
}
must_fail() {
  local code=$1 status=$2 launcher=$3
  shift 3
  local actual=0
  info "$launcher" "$@" > "$work/failure.stdout" 2> "$work/failure.stderr" || actual=$?
  [[ "$actual" == "$status" && ! -s "$work/failure.stdout" ]]
  printf '%s\n' "$code" | cmp - "$work/failure.stderr"
}

check_identity "$one" "$work/real.receipt" "$assets/SHA256SUMS"
check_identity "$two" "$fixture/release.receipt" "$work/fixture-assets/SHA256SUMS"
[[ "$(info "$one/bin/fundlix" --version)" == "Fundlix $version" ]]
must_fail FUNDLIX_RELEASE_INFO_USAGE 2 "$one/bin/fundlix" --release-info

# Wrong independent, otherwise valid metadata from another install: never
# report the other version, even if both files are replaced together.
mv -- "$one/release.receipt" "$work/receipt.saved"
mv -- "$one/install.sha256" "$work/checksum.saved"
for item in release.receipt install.sha256; do cp -- "$two/$item" "$one/$item"; done
must_fail FUNDLIX_RELEASE_INFO_INVALID_METADATA 1 "$one/bin/fundlix" --release-info --json
cp -- "$work/receipt.saved" "$one/release.receipt"
must_fail FUNDLIX_RELEASE_INFO_INVALID_METADATA 1 "$one/bin/fundlix" --release-info --json
cp -- "$work/checksum.saved" "$one/install.sha256"

# Missing, NUL-contaminated, and symlinked metadata including a matching target.
mv -- "$one/release.receipt" "$work/receipt.blob"
must_fail FUNDLIX_RELEASE_INFO_INVALID_METADATA 1 "$one/bin/fundlix" --release-info --json
ln -s -- "$work/receipt.blob" "$one/release.receipt"
must_fail FUNDLIX_RELEASE_INFO_INVALID_METADATA 1 "$one/bin/fundlix" --release-info --json
unlink "$one/release.receipt"
cp -- "$work/receipt.blob" "$one/release.receipt"
printf '\0' >> "$one/release.receipt"
must_fail FUNDLIX_RELEASE_INFO_INVALID_METADATA 1 "$one/bin/fundlix" --release-info --json
cp -- "$work/receipt.blob" "$one/release.receipt"
mv -- "$one/install.sha256" "$work/checksum.blob"
ln -s -- "$work/checksum.blob" "$one/install.sha256"
must_fail FUNDLIX_RELEASE_INFO_INVALID_METADATA 1 "$one/bin/fundlix" --release-info --json
unlink "$one/install.sha256"
cp -- "$work/checksum.blob" "$one/install.sha256"
check_identity "$one" "$work/real.receipt" "$assets/SHA256SUMS"
check_identity "$two" "$fixture/release.receipt" "$work/fixture-assets/SHA256SUMS"
test ! -e "$work/forbidden-called"
echo 'Installed identities read independently from real and synthetic archives; malformed/swapped/missing/symlink receipts refused. No Node, network, model or database during readback.'
