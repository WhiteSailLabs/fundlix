"""Read-only release handoff. No npm or GitHub write credentials."""
import base64
import hashlib
import json
import os
import re
import sys
import tarfile
import urllib.request
from io import BytesIO
from pathlib import Path

REPO = 'hpoenixf/fundlix'
REGISTRY = 'https://registry.npmjs.org/'
VERSION = r'(?:0|[1-9][0-9]*)(?:\.(?:0|[1-9][0-9]*)){2}'


def require(ok):
    if not ok:
        raise ValueError('CLI release evidence mismatch')


def fetch(url):
    with urllib.request.urlopen(url, timeout=25) as response:
        data = response.read(32 * 1024 * 1024 + 1)
        require(len(data) <= 32 * 1024 * 1024 and response.url == url)
        return data


def source(run, get):
    sha = run['head_sha']
    require(run['head_repository']['id'] == run['repository']['id'] == 1434437757
            and run['path'] == '.github/workflows/release.yml'
            and run['event'] == 'push' and run['conclusion'] == 'success'
            and re.fullmatch('[0-9a-f]{40}', sha))
    manifest = json.loads(base64.b64decode(get('contents/.github/release.json?ref=' + sha)['content']))
    version = manifest['version']
    require(re.fullmatch(VERSION, version) and run['head_branch'] == 'release/' + version
            and manifest['publish'] is True)
    tag = 'v' + version
    release = get('releases/tags/' + tag)
    ref = get('git/ref/tags/' + tag)['object']
    candidate = manifest['candidateSha']
    require(ref['type'] == 'commit' and ref['sha'] == sha and release['tag_name'] == tag
            and not release['draft'] and not release['prerelease']
            and re.fullmatch('[0-9a-f]{40}', candidate)
            and get('commits/' + sha)['parents'][0]['sha'] == candidate)
    digest = manifest['deploymentAsset']['sha256']
    require(re.fullmatch('[0-9a-f]{64}', digest) and
            [a['digest'] for a in release['assets'] if a['name'] == 'fundlix-linux-x64.tar.gz']
            == ['sha256:' + digest])
    return version, candidate


def inventory(blob, version):
    files = {}
    size = 0
    with tarfile.open(fileobj=BytesIO(blob), mode='r:gz') as archive:
        for item in archive:
            name = item.name
            size += item.size
            require(item.isfile() and name.startswith('package/') and '..' not in name.split('/')
                    and name not in files and size <= 64 * 1024 * 1024 and len(files) < 10000)
            data = archive.extractfile(item).read()
            if name == 'package/package.json':
                pkg = json.loads(data)
                require(pkg['name'] == '@fundlix/cli' and pkg.pop('version') == version)
                if pkg['publishConfig']['tag'] == 'latest':
                    del pkg['publishConfig']['tag']
                data = json.dumps(pkg, sort_keys=True).encode()
            elif name == 'package/packages/cli/version.mjs':
                require(data.strip() == f"export const version = '{version}';".encode())
                data = b'VERSION'
            elif name == 'package/README.md':
                data = re.sub(rb'^cli_version="' + re.escape(version.encode()) + rb'"$',
                              b'cli_version="VERSION"', data, flags=re.M)
            files[name] = (item.mode & 0o111, hashlib.sha256(data).hexdigest())
    require('package/package.json' in files and 'package/packages/cli/version.mjs' in files)
    return files


def compare(blob, version, registry, download):
    require(registry['name'] == '@fundlix/cli' and re.fullmatch(VERSION, version))
    latest = registry['dist-tags']['latest']
    require(re.fullmatch(VERSION, latest))
    exists = version in registry['versions']
    previous = version if exists else latest
    dist = registry['versions'][previous]['dist']
    url = REGISTRY + '@fundlix/cli/-/cli-' + previous + '.tgz'
    require(dist['tarball'] == url)
    old = download(url)
    require(dist['integrity'] == 'sha512-' + base64.b64encode(hashlib.sha512(old).digest()).decode())
    equal = inventory(blob, version) == inventory(old, previous)
    if exists:
        require(equal)
        return 'ALREADY_PUBLISHED'
    require(tuple(map(int, version.split('.'))) > tuple(map(int, latest.split('.'))))
    return 'SKIP_UNCHANGED' if equal else 'NEEDS_PROTECTED_PUBLISH'


def write_outputs(path, version, commit):
    require(re.fullmatch(VERSION, version) and re.fullmatch('[0-9a-f]{40}', commit))
    with open(path, 'a') as out:
        print('version=' + version, file=out)
        print('source=' + commit, file=out)


if __name__ == '__main__':
    if sys.argv[1] == 'resolve':
        run = json.loads(Path(os.environ['GITHUB_EVENT_PATH']).read_text())['workflow_run']
        version, commit = source(run, lambda path: json.loads(fetch(
            'https://api.github.com/repos/' + REPO + '/' + path)))
        write_outputs(os.environ['GITHUB_OUTPUT'], version, commit)
    else:
        version, commit = sys.argv[2:]
        blob = Path(f'preview/fundlix-cli-{version}.tgz').read_bytes()
        status = compare(blob, version, json.loads(fetch(REGISTRY + '@fundlix%2fcli')), fetch)
        receipt = dict(status=status, version=version, source=commit,
                       sha256=hashlib.sha256(blob).hexdigest(), publishedByThisRun=False)
        with open('cli-decision.json', 'x') as fp:
            json.dump(receipt, fp, sort_keys=True)
        print(json.dumps(receipt))
        with open(os.environ['GITHUB_STEP_SUMMARY'], 'a') as out:
            print(json.dumps(receipt), file=out)
