#!/usr/bin/env bash
# Only public GitHub metadata and versioned official assets enter this check.
set -euo pipefail
umask 077
export LC_ALL=C
[[ $# == 2 ]] || { echo 'Usage: public-release-install.sh vMAJOR.MINOR.PATCH RECEIPT_DIR' >&2; exit 2; }
tag=$1
[[ "$tag" =~ ^v(0|[1-9][0-9]{0,5})\.(0|[1-9][0-9]{0,5})\.(0|[1-9][0-9]{0,5})$ ]] || exit 2
[[ $(uname -sm) == 'Linux x86_64' && $(id -u) != 0 && $(node -v) == v26.15.1 ]]
out=$(realpath -m -- "$2")
mkdir -p -- "$out"
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
# Do not inherit a token, user configuration, model keys or account data.
clean() { env -i HOME="$work/user" PATH="$PATH" LANG=C "$@"; }
mkdir "$work/user" "$work/empty-cwd"
cd "$work/empty-cwd"
get() {
  local phase=$4 status rc=0
  local -a options=(--location)
  if [[ "$1" == "$api/"* && -n "${GITHUB_TOKEN:-}" ]]; then
    options=(--header "Authorization: Bearer $GITHUB_TOKEN")
  fi
  printf 'public-install phase=%s\n' "$phase"
  status=$(clean curl -q --fail-with-body --silent --show-error "${options[@]}" --retry 1 \
    --retry-max-time 15 --proto '=https' --proto-redir '=https' --connect-timeout 10 --max-time 90 \
    --max-filesize "$3" --dump-header "$work/http.headers" --write-out '%{http_code}' \
    --output "$2" -- "$1") || rc=$?
  if (( rc )); then
    printf 'public-install request_failed phase=%s http=%s curl_exit=%s\n' "$phase" "$status" "$rc" >&2
    # Only allowlisted public rate-limit fields; never print arbitrary headers or bodies.
    awk 'BEGIN { IGNORECASE=1 }
      /^x-ratelimit-(limit|remaining|reset|resource):|^retry-after:/ { sub(/\r$/, ""); print }
    ' "$work/http.headers" >&2
    if [[ "$phase" == api-* && -f "$2" ]]; then
      jq -r '.message // empty | if test("^API rate limit exceeded") then
        "public-install official_response=API rate limit exceeded"
        elif . == "Not Found" then "public-install official_response=Not Found"
        elif . == "Forbidden" then "public-install official_response=Forbidden"
        else "public-install official_response=unclassified; inspect the official response separately" end' \
        "$2" >&2 2>/dev/null || true
    fi
    return "$rc"
  fi
}
api=https://api.github.com/repos/hpoenixf/fundlix
get "$api/commits/$tag" "$work/tag.json" 1048576 api-publication-commit
publication=$(jq -er '.sha | select(test("^[a-f0-9]{40}$"))' "$work/tag.json")
if [[ -n "${EXPECTED_PUBLICATION_SHA:-}" && "$publication" != "$EXPECTED_PUBLICATION_SHA" ]]; then
  echo 'The official tag does not point to this publication run.' >&2
  exit 1
fi
raw="https://raw.githubusercontent.com/hpoenixf/fundlix/$publication"
get "$raw/.github/release.json" "$work/spec.json" 65536 raw-publication-contract
jq -e --arg version "${tag#v}" '.publish == true and .version == $version and
  (.candidateSha | test("^[a-f0-9]{40}$")) and
  (.deploymentAsset.sha256 | test("^[a-f0-9]{64}$"))' "$work/spec.json" >/dev/null
candidate=$(jq -r .candidateSha "$work/spec.json")
digest=$(jq -r .deploymentAsset.sha256 "$work/spec.json")
get "$api/commits/$candidate" "$work/candidate.json" 1048576 api-candidate-tree
tree=$(jq -er '.commit.tree.sha | select(test("^[a-f0-9]{40}$"))' "$work/candidate.json")
get "$api/releases/tags/$tag" "$work/release.json" 1048576 api-release-assets
jq -e --arg tag "$tag" --arg digest "sha256:$digest" '
  .tag_name == $tag and .draft == false and .prerelease == false and
  ([.assets[] | select(.name == "fundlix-linux-x64.tar.gz" and .digest == $digest)] | length) == 1
' "$work/release.json" >/dev/null
unset GITHUB_TOKEN
get "$raw/install.sh" "$work/install.sh" 65536 raw-installer
# The installer itself downloads the official versioned assets anonymously,
# rejects unsafe archive layouts and validates SHA256SUMS before extraction.
printf 'public-install phase=official-release-asset-download-and-install\n'
if clean bash "$work/install.sh" --version "$tag" --prefix "$work/releases"; then
  printf 'public-install phase=installed-identity\n'
else
  rc=$?
  printf 'public-install failed phase=official-release-asset-download-and-install exit=%s\n' "$rc" >&2
  exit "$rc"
fi
app="$work/releases/$tag"
test "$(cat "$app/install.sha256")" = "$digest  fundlix-linux-x64.tar.gz"
grep -Fxq "commit=$candidate" "$app/release.receipt"
grep -Fxq "tree=$tree" "$app/release.receipt"
test "$(clean "$app/bin/fundlix" --version)" = "Fundlix ${tag#v}"
clean "$app/bin/fundlix" --release-info --json > "$out/installed.json"
jq -e --arg v "${tag#v}" --arg c "$candidate" --arg t "$tree" --arg d "$digest" '
  .schema == "fundlix-installed-release@1" and .version == $v and
  .commit == $c and .tree == $t and .archiveSha256 == $d' "$out/installed.json" >/dev/null
clean "$app/bin/fundlix" research --help > "$work/help.txt"
grep -Fq 'run ask --project DIR' "$work/help.txt"
clean "$app/bin/fundlix" agent --case document-compare --output "$work/runs" > "$work/demo.json"
clean node --input-type=module - "$work/demo.json" <<'JS'
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
const result = JSON.parse(readFileSync(process.argv[2], 'utf8'));
assert.equal(result.mode, 'fixture');
assert.equal(result.cases.length, 4);
for (const c of result.cases) {
  assert.equal(c.status, 'completed');
  assert.equal(createHash('sha256').update(readFileSync(join(c.directory, 'report.md'))).digest('hex'), c.receipt.sha256);
}
JS
clean "$app/bin/fundlix" cashfloor --json \
  --input "$app/dist/fixtures/wealth-life/cashfloor-opening-funding.v1.json" > "$work/cash.json"
jq -e '.monthlyAdditional == "1500.00" and (.months | length) == 12' "$work/cash.json" >/dev/null
jq -n --arg tag "$tag" --arg publication "$publication" --arg installer "$(sha256sum "$work/install.sh" | cut -d ' ' -f1)" \
  --slurpfile installed "$out/installed.json" '{schema:"fundlix-public-install@1", tag:$tag,
    publicationCommit:$publication, installerSha256:$installer, installed:$installed[0],
    platform:"linux/x64", node:"26.15.1", anonymous:true,
    checks:{officialArchive:true, installedIdentity:true, fixtureReports:4, researchHelp:true, cashfloorMonths:12}}' \
  > "$out/verification.json"
cat "$out/verification.json"
