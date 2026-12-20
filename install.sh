#!/usr/bin/env bash
set -euo pipefail
umask 077
export LC_ALL=C

usage() {
  cat <<'USAGE'
Usage: bash install.sh --version vMAJOR.MINOR.PATCH [--prefix ABSOLUTE_DIR] [--from-local DIR]
       bash install.sh --verify-only --version vMAJOR.MINOR.PATCH [--from-local DIR]
Installs a versioned Fundlix CLI bundle without sudo or PATH changes.
Downloads only that version's official GitHub release assets unless --from-local is supplied.
Verification checks the bundle without extracting it to an install directory or running Node.js.
Preview: Linux x86-64 with GNU tar/coreutils; installation requires Node.js 26.15.1.
USAGE
}
fail() { printf 'Fundlix installer: %s\n' "$*" >&2; exit 1; }

version='' prefix='' local_bundle='' verify_only=0
while (( $# )); do
  case "$1" in
    --help) usage; exit 0 ;;
    --verify-only) (( ! verify_only )) || fail 'Specify verification mode once.'; verify_only=1; shift ;;
    --version|--prefix|--from-local)
      (( $# >= 2 )) && [[ -n "$2" && "$2" != --* ]] || fail "Missing value for $1."
      case "$1" in
        --version) [[ -z "$version" ]] || fail 'Specify the version once.'; version=$2 ;;
        --prefix) [[ -z "$prefix" ]] || fail 'Specify the prefix once.'; prefix=$2 ;;
        --from-local) [[ -z "$local_bundle" ]] || fail 'Specify the local bundle once.'; local_bundle=$2 ;;
      esac
      shift 2 ;;
    *) fail 'Unknown argument. See --help.' ;;
  esac
done
[[ "$version" =~ ^v(0|[1-9][0-9]{0,5})\.(0|[1-9][0-9]{0,5})\.(0|[1-9][0-9]{0,5})$ ]] ||
  fail 'Set an exact release tag such as vMAJOR.MINOR.PATCH; latest is not accepted.'
[[ $(uname -s) == Linux && $(uname -m) == x86_64 ]] || fail 'No bundle for this platform.'
[[ $(id -u) != 0 ]] || fail 'Run as an ordinary user, without sudo.'
for command in tar sha256sum stat mktemp; do
  command -v "$command" >/dev/null || fail "Missing command: $command."
done
if (( verify_only )); then
  [[ -z "$prefix" ]] || fail 'Verification does not accept an install prefix.'
  work=$(mktemp -d -- "${TMPDIR:-/tmp}/.fundlix-verify.XXXXXXXX")
else
  [[ $(node --version 2>/dev/null) == v26.15.1 ]] || fail 'This bundle requires Node.js 26.15.1.'
  prefix=${prefix:-${XDG_DATA_HOME:-${HOME:?A user home is required}/.local/share}/fundlix}
  [[ "$prefix" == /* && ! -L "$prefix" ]] || fail 'Use a private absolute install directory, not a symlink.'
  mkdir -p -- "$prefix"
  prefix=$(cd -- "$prefix" && pwd -P)
  [[ -O "$prefix" && $(stat -c %a -- "$prefix") =~ ^[0-7][0145][0145]$ ]] ||
    fail 'The install directory must be owned by you and not writable by other users.'
  destination="$prefix/$version"
  [[ ! -e "$destination" && ! -L "$destination" ]] || fail 'Version already installed; nothing was replaced.'
  work=$(mktemp -d -- "$prefix/.fundlix-install.XXXXXXXX")
fi
trap 'rm -rf -- "$work"' EXIT
asset=fundlix-linux-x64.tar.gz
expected_manifest_bytes=$((64 + 2 + ${#asset} + 1))
if [[ -n "$local_bundle" ]]; then
  for f in SHA256SUMS "$asset"; do
    [[ -f "$local_bundle/$f" && ! -L "$local_bundle/$f" ]] || fail 'Local bundle or SHA256SUMS is missing.'
    cp -- "$local_bundle/$f" "$work/$f"
  done
else
  command -v curl >/dev/null || fail 'curl is required for a public download.'
  base="https://github.com/hpoenixf/fundlix/releases/download/$version"
  download() {
    curl -q --proto '=https' --proto-redir '=https' --tlsv1.2 --fail --silent --show-error \
      --location --retry 1 --connect-timeout 10 --max-time 90 --max-filesize "$2" \
      --output "$work/$1" -- "$base/$1" ||
      fail "Verified assets are unavailable for $version. Check the release Assets; source snapshots are not install bundles."
  }
  download SHA256SUMS "$expected_manifest_bytes"
  download "$asset" 134217728
fi
[[ $(stat -c %s -- "$work/SHA256SUMS") == "$expected_manifest_bytes" ]] || fail 'Invalid checksum manifest.'
IFS= read -r line < "$work/SHA256SUMS" || fail 'Invalid checksum manifest.'
digest=${line%% *}
[[ "$digest" =~ ^[0-9a-f]{64}$ && "$line" == "$digest  $asset" ]] || fail 'Invalid checksum manifest.'
actual=$(sha256sum -- "$work/$asset")
[[ "${actual%% *}" == "$digest" ]] || fail 'SHA-256 mismatch; the bundle was not extracted.'

# Admit only the layout produced by build-open-release.sh. GNU tar still
# performs its own path/link checks. Ordinary npm .bin symlinks are expected.
tar --quoting-style=escape -tzf "$work/$asset" | awk '
  !/^(dist\/|node_modules\/|package(-lock)?[.]json$|release[.]receipt$)/ ||
  /(^|\/)\.{1,2}(\/|$)/ || /[^a-zA-Z0-9_.*@\/+-]/ { bad=1 }
  END { exit (bad || NR==0) }
' || fail 'Unexpected archive paths.'
tar --numeric-owner --quoting-style=escape -tvzf "$work/$asset" | awk '
  /^-/ {
    if ($NF=="dist/src/agent/cli.mjs" || $NF=="dist/src/research-cli.mjs" ||
        $NF=="dist/src/finance/cashfloor-cli.mts" || $NF=="release.receipt") count[$NF]++
    next
  }
  /^d/ { next }
  /^l/ && $(NF-2) ~ /^node_modules\/[.]bin\/[a-zA-Z0-9_.-]+$/ &&
    $NF ~ /^\.\.\/[a-zA-Z0-9_@-][a-zA-Z0-9_@.\/-]*$/ &&
    substr($NF,4) !~ /(^|\/)\.{1,2}(\/|$)/ { next }
  { bad=1 }
  END {
    if (bad || NR==0) exit 1
    for (file in count)
      if (count[file]==1) print file
  }
' > "$work/entries" || fail 'Unexpected archive entry type.'
tar -xOzf "$work/$asset" release.receipt > "$work/release.receipt" || fail 'Bundle receipt is missing.'
grep -Fxq "version=${version#v}" "$work/release.receipt" &&
  grep -Fxq 'platform=linux/x64' "$work/release.receipt" &&
  grep -Fxq 'node=26.15.1' "$work/release.receipt" &&
  grep -Eq '^commit=[a-f0-9]{40}$' "$work/release.receipt" &&
  grep -Eq '^tree=[a-f0-9]{40}$' "$work/release.receipt" || fail 'Bundle receipt does not match the requested version or platform.'

if (( verify_only )); then
  [[ $(wc -l < "$work/entries") == 4 ]] || fail 'CLI entry or release receipt is missing or duplicated.'
  printf 'Verified Fundlix %s linux/x64 SHA-256 %s\n' "$version" "$digest"
  exit 0
fi

mkdir -- "$work/payload"
tar --extract --gzip --file "$work/$asset" --directory "$work/payload" \
  --no-same-owner --no-same-permissions --keep-old-files || fail 'Unable to extract bundle.'
for file in dist/src/agent/cli.mjs dist/src/research-cli.mjs dist/src/finance/cashfloor-cli.mts; do
  [[ -f "$work/payload/$file" && ! -L "$work/payload/$file" ]] || fail 'CLI entry is missing.'
done
mkdir -- "$work/payload/bin"
# Bind the installed metadata pair at install time; no new receipt file or claim
# of signed origin. Each versioned launcher gets its own expected bytes.
receipt_digest=$(sha256sum -- "$work/payload/release.receipt")
receipt_digest=${receipt_digest%% *}
{
  printf '%s\n' '#!/usr/bin/env bash' 'set -euo pipefail'
  printf "expected_receipt='%s'\nexpected_archive='%s'\n" "$receipt_digest" "$digest"
  cat <<'LAUNCHER'
root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)
release_info() {
  local LC_ALL=C snapshot size metadata actual field value version='' commit='' tree=''
  [[ $# == 1 && "$1" == --json ]] || { printf '%s\n' 'FUNDLIX_RELEASE_INFO_USAGE' >&2; return 2; }
  read_metadata() {
    local file=$1
    [[ -f "$file" && ! -L "$file" ]] || return 1
    size=$(stat -c %s -- "$file" 2>/dev/null) || return 1
    (( size > 0 && size <= 4096 )) || return 1
    snapshot=''
    # A successful read reached a NUL delimiter or the bound, not expected EOF.
    if IFS= read -r -d '' -n 4097 snapshot 2>/dev/null < "$file"; then return 1; fi
    [[ ${#snapshot} == "$size" ]]
  }
  invalid_metadata() { printf '%s\n' 'FUNDLIX_RELEASE_INFO_INVALID_METADATA' >&2; return 1; }
  read_metadata "$root/release.receipt" || { invalid_metadata; return 1; }
  metadata=$snapshot
  actual=$(printf '%s' "$metadata" | sha256sum) || { invalid_metadata; return 1; }
  [[ ${actual%% *} == "$expected_receipt" ]] || { invalid_metadata; return 1; }
  read_metadata "$root/install.sha256" || { invalid_metadata; return 1; }
  [[ "$snapshot" == "$expected_archive  fundlix-linux-x64.tar.gz"$'\n' ]] || { invalid_metadata; return 1; }
  while IFS='=' read -r field value; do
    case "$field" in
      version)
        [[ -z "$version" && "$value" =~ ^(0|[1-9][0-9]{0,5})\.(0|[1-9][0-9]{0,5})\.(0|[1-9][0-9]{0,5})$ ]] ||
          { invalid_metadata; return 1; }
        version=$value ;;
      commit)
        [[ -z "$commit" && "$value" =~ ^[0-9a-f]{40}$ ]] || { invalid_metadata; return 1; }
        commit=$value ;;
      tree)
        [[ -z "$tree" && "$value" =~ ^[0-9a-f]{40}$ ]] || { invalid_metadata; return 1; }
        tree=$value ;;
    esac
  done <<< "$metadata"
  [[ -n "$version" && -n "$commit" && -n "$tree" ]] || { invalid_metadata; return 1; }
  printf '{"schema":"fundlix-installed-release@1","version":"%s","commit":"%s","tree":"%s","archiveSha256":"%s"}\n' \
    "$version" "$commit" "$tree" "$expected_archive"
}
case "${1:---help}" in
  agent) shift; exec node "$root/dist/src/agent/cli.mjs" "$@" ;;
  research) shift; exec node "$root/dist/src/research-cli.mjs" "$@" ;;
  cashfloor) shift; exec node "$root/dist/src/finance/cashfloor-cli.mts" "$@" ;;
  --version) sed -n 's/^version=/Fundlix /p' "$root/release.receipt" ;;
  --release-info) shift; release_info "$@" ;;
  --help) printf 'Usage: fundlix {agent|research|cashfloor} [args]\n       fundlix --release-info --json\n' ;;
  *) printf 'Unknown Fundlix command. See --help.\n' >&2; exit 2 ;;
esac
LAUNCHER
} > "$work/payload/bin/fundlix"
chmod u+x -- "$work/payload/bin/fundlix"
printf '%s  %s\n' "$digest" "$asset" > "$work/payload/install.sha256"
# Keep versions side by side. A concurrent install cannot replace the winner.
mv -nT -- "$work/payload" "$destination"
[[ ! -d "$work/payload" ]] || fail 'Version already installed; nothing was replaced.'
printf 'Installed Fundlix %s. Run: %q agent --case document-compare\n' "$version" "$destination/bin/fundlix"
