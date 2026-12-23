import base64
import hashlib
import io
import json
from pathlib import Path
import runpy
import tarfile
import unittest
import tempfile

m = runpy.run_path(str(Path(__file__).with_name('cli-delta.py')))


def pack(v, body=b'content'):
    data = io.BytesIO()
    with tarfile.open(fileobj=data, mode='w:gz') as archive:
        for name, payload in {
            'package.json': json.dumps(dict(name='@fundlix/cli', version=v,
                                            publishConfig=dict(tag='latest'))).encode(),
            'README.md': f'cli_version="{v}"'.encode(),
            'packages/cli/version.mjs': f"export const version = '{v}';".encode(),
            'src/entry.js': body
        }.items():
            item = tarfile.TarInfo('package/' + name)
            item.size = len(payload)
            item.mtime = int(v[-1])
            archive.addfile(item, io.BytesIO(payload))
    return data.getvalue()


class Delta(unittest.TestCase):
    def test_outputs(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'GITHUB_OUTPUT'
            version, commit = '1.0.1', 'b' * 40
            m['write_outputs'](path, version, commit)
            rows = path.read_text().splitlines()
            self.assertEqual(len(rows), 2)
            self.assertEqual(dict(row.split('=', 1) for row in rows),
                             {'version': version, 'source': commit})
            for v, sha in [(version + chr(10) + 'source=bad', commit), (version, '')]:
                with self.assertRaises(ValueError):
                    m['write_outputs'](path, v, sha)
            self.assertEqual(rows, path.read_text().splitlines())

    def test_publisher_pins_match_checked_in_sources(self):
        root = Path(__file__).resolve().parent
        verifier = (root / 'verify-cli.mjs').read_text()
        for path in (root / 'cli-delta.py', root / 'workflows/cli-release-delta.yml'):
            self.assertIn(hashlib.sha256(path.read_bytes()).hexdigest(), verifier)

    def test_content(self):
        old = pack('1.0.0')
        dist = dict(tarball=m['REGISTRY'] + '@fundlix/cli/-/cli-1.0.0.tgz',
                    integrity='sha512-' + base64.b64encode(hashlib.sha512(old).digest()).decode())
        registry = {'name': '@fundlix/cli', 'dist-tags': {'latest': '1.0.0'},
                    'versions': {'1.0.0': {'dist': dist}}}
        def compare(blob, v='1.0.1'):
            return m['compare'](blob, v, registry, lambda _: old)
        self.assertEqual(compare(pack('1.0.1')), 'SKIP_UNCHANGED')
        self.assertEqual(compare(pack('1.0.1', b'changed')), 'NEEDS_PROTECTED_PUBLISH')
        self.assertEqual(compare(old, '1.0.0'), 'ALREADY_PUBLISHED')
        with self.assertRaises(ValueError):
            compare(pack('1.0.0', b'conflict'), '1.0.0')
        dist['integrity'] = 'bad'
        with self.assertRaises(ValueError):
            compare(old, '1.0.0')

    def test_origin(self):
        run = dict(repository=dict(id=1434437757), head_repository=dict(id=1434437757),
                   path='.github/workflows/release.yml', event='push', conclusion='success',
                   head_sha='a'*40, head_branch='release/1.0.0')
        intent = dict(candidateSha='b'*40, deploymentAsset=dict(sha256='c'*64),
                      publish=True, version='1.0.0')
        responses = dict(contents=dict(content=base64.b64encode(json.dumps(intent).encode())),
                         git=dict(object=dict(type='commit', sha='a'*40)),
                         releases=dict(draft=False, prerelease=False, tag_name='v1.0.0',
                                       assets=[dict(name='fundlix-linux-x64.tar.gz',digest='sha256:'+'c'*64)]),
                         commits=dict(parents=[dict(sha='b'*40)]))
        def resolve():
            return m['source'](run, lambda path: responses[path.split('/')[0]])
        self.assertEqual(resolve(), ('1.0.0','b'*40))
        for k in ('git','commits'):
            entry = responses[k].get('object') or responses[k]['parents'][0]
            original = entry['sha']
            entry['sha'] = 'd'*40
            with self.assertRaises(ValueError):
                resolve()
            entry['sha'] = original
        run['head_repository']['id'] = 1
        with self.assertRaises(ValueError):
            resolve()


if __name__ == '__main__':
    unittest.main()
