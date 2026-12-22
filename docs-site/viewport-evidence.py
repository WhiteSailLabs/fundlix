"""Render the checked-out public product pages; never visit the live site or a workspace."""
import argparse
import base64
import hashlib
import http.server
import json
import mimetypes
import os
from pathlib import Path
import shutil
import socket
import subprocess
import tempfile
import threading
import time
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import Request, urlopen
PUBLIC = Path(__file__).resolve().parent / 'public'
PAGES = [f'/fundlix/{lang}{route}/' for lang in ('', 'zh-CN/') for route in ('product', 'suite', 'try')]
KEYS = {'Tab': '\ue004', 'Enter': '\ue007', 'Escape': '\ue00c'}
METRICS = """
const visible = e => e.checkVisibility({checkVisibilityCSS:true}) && e.getClientRects().length;
const width = document.documentElement.clientWidth;
const bounds = e => {const r=e.getBoundingClientRect();return {text:e.textContent.trim().slice(0,70),left:r.left,right:r.right}};
const controls = Array.from(document.querySelectorAll('a.button, button, summary, nav a')).filter(visible);
const headings = Array.from(document.querySelectorAll('h1,h2,h3,h4')).filter(visible).map(e=>e.textContent.trim());
const duplicateLinks=[];
for (const group of document.querySelectorAll('nav, .actions')) {
  const seen=new Set();
  for(const a of Array.from(group.querySelectorAll('a[href]')).filter(visible)){
    const key=[a.textContent.trim(),a.href].join(' ');
    if(seen.has(key))duplicateLinks.push(key);seen.add(key);
  }
}
return {width,rootWidth:document.documentElement.scrollWidth,bodyWidth:document.body.scrollWidth,
  viewport:innerWidth,controls:controls.length,overflowingControls:controls.map(bounds).filter(v=>v.left < -1 || v.right > width+1),
  adjacentRepeatedHeadings:headings.filter((h,i)=>i&&h===headings[i-1]),
  sameGroupRepeatedLinks:duplicateLinks,h1:document.querySelector('h1')?.textContent.trim()||null,
  loopbackLinks:Array.from(document.links).filter(a=>a.hostname==='localhost'||a.hostname==='127.0.0.1'||a.hostname==='[::1]').filter(a=>a.origin!==location.origin).length,
  offOriginResources:performance.getEntriesByType('resource').map(e=>e.name).filter(s=>new URL(s,location.href).origin!==location.origin)};
"""

def json_api(url, method='GET', body=None):
    data = json.dumps(body).encode() if body is not None else None
    req = Request(url, data=data, method=method, headers={'Content-Type': 'application/json'})
    try:
        with urlopen(req, timeout=20) as response:
            return json.load(response)['value']
    except HTTPError as error:
        raise RuntimeError(f'WebDriver {method} {urlsplit(url).path}: {json.loads(error.read()).get('value', {}).get('message', 'unknown WebDriver error').splitlines()[0][:180]}') from error

def public_fixture():
    files = {'/fundlix/' + p.relative_to(PUBLIC).as_posix(): p for p in PUBLIC.rglob('*') if p.is_file() and (not p.is_symlink())}

    class Handler(http.server.BaseHTTPRequestHandler):

        def log_message(self, *args):
            pass

        def do_GET(self):
            path = urlsplit(self.path).path
            p = files.get(path + 'index.html' if path.endswith('/') else path)
            if p is None:
                self.send_error(404)
                return
            body = p.read_bytes()
            self.send_response(200)
            self.send_header('Content-Type', mimetypes.guess_type(str(p))[0] or 'application/octet-stream')
            self.send_header('Content-Length', str(len(body)))
            self.end_headers()
            self.wfile.write(body)
    return (http.server.ThreadingHTTPServer(('127.0.0.1', 0), Handler), files)

def run(out):
    browser = os.environ.get('CHROME_BIN') or shutil.which('google-chrome') or shutil.which('chromium')
    driver = os.environ.get('CHROMEDRIVER') or shutil.which('chromedriver')
    if not (browser and driver):
        raise RuntimeError('Both a local Chrome/Chromium and matching ChromeDriver are required; nothing is installed automatically.')
    out.mkdir(parents=True, exist_ok=True)
    origin_server, files = public_fixture()
    threading.Thread(target=origin_server.serve_forever, daemon=True).start()
    origin = f'http://127.0.0.1:{origin_server.server_port}'
    with socket.socket() as s:
        s.bind(('127.0.0.1', 0))
        port = s.getsockname()[1]
    base = f'http://127.0.0.1:{port}'
    receipt = {'code': subprocess.check_output(['git', 'rev-parse', 'HEAD'], text=True).strip(), 'scope': 'checked-out static files only; emulated CSS widths in desktop Chrome; not production, physical devices or user adoption', 'sources': {key: hashlib.sha256(p.read_bytes()).hexdigest() for key, p in sorted(files.items())}, 'pages': [], 'errors': []}
    session = None
    with tempfile.TemporaryDirectory() as profile, subprocess.Popen([driver, f'--port={port}'], stdout=subprocess.DEVNULL) as proc:
        try:
            for _ in range(100):
                try:
                    if json_api(base + '/status').get('ready'):
                        break
                except (URLError, ConnectionError):
                    pass
                if proc.poll() is not None:
                    raise RuntimeError('ChromeDriver exited before accepting a session')
                time.sleep(0.1)
            caps = {'browserName': 'chrome', 'goog:chromeOptions': {'binary': browser, 'args': ['--headless=new', '--disable-background-networking', '--disable-extensions', '--no-first-run', '--user-data-dir=' + profile, '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1']}}
            sess = json_api(base + '/session', 'POST', {'capabilities': {'alwaysMatch': caps}})
            session = base + '/session/' + sess['sessionId']
            receipt['browser'] = sess['capabilities']['browserVersion']
            receipt['driver'] = sess['capabilities'].get('chrome', {}).get('chromedriverVersion', 'unknown').split(' ')[0]

            def post(path, data):
                return json_api(session + path, 'POST', data)

            def js(code, *args):
                return post('/execute/sync', {'script': code, 'args': list(args)})

            def cdp(cmd, params):
                return post('/goog/cdp/execute', {'cmd': cmd, 'params': params})

            def key(k):
                return post('/actions', {'actions': [{'type': 'key', 'id': 'reader', 'actions': [{'type': 'keyDown', 'value': KEYS[k]}, {'type': 'keyUp', 'value': KEYS[k]}]}]})

            def tab_to(selector):
                for i in range(160):
                    if js('return document.activeElement.matches(arguments[0])', selector):
                        return i
                    key('Tab')
                raise RuntimeError(f'unreachable by Tab: {selector}')
            cdp('DOM.enable', {})
            cdp('CSS.enable', {})
            cdp('Network.enable', {})
            cdp('Network.setBlockedURLs', {'urls': ['*://localhost:19876/*', '*://127.0.0.1:19876/*', 'https://*']})
            for width, height in ((360, 800), (390, 844), (1280, 800)):
                cdp('Emulation.setDeviceMetricsOverride', {'width': width, 'height': height, 'deviceScaleFactor': 1, 'mobile': False})
                for path in PAGES:
                    row = {'path': path, 'requestedWidth': width, 'requestedHeight': height}
                    receipt['pages'].append(row)
                    try:
                        post('/url', {'url': origin + path})
                        row.update(js(METRICS))
                        if '/zh-CN/' in path:
                            # Fontconfig coverage alone does not prove this browser painted Chinese.
                            # Compare actual glyph pixels in the heading's computed font. A missing
                            # fallback paints the same tofu rectangle for each unrelated character.
                            glyph = js("""
const c=document.createElement('canvas'); c.width=96; c.height=96;
const ctx=c.getContext('2d',{willReadFrequently:true});
ctx.font='48px '+getComputedStyle(document.querySelector('h1')).fontFamily;
const samples=Array.from('基金涨跌');
const masks=samples.map(ch=>{ctx.clearRect(0,0,96,96);ctx.fillText(ch,6,68);
return Array.from(ctx.getImageData(0,0,96,96).data).filter((_,i)=>i%4===3).join(',');});
return {sample:samples.join(''),distinctMasks:new Set(masks).size,
nonblank:masks.every(mask=>/[1-9]/.test(mask))};
""")
                            root = cdp('DOM.getDocument', {'depth': 0})['root']['nodeId']
                            h1 = cdp('DOM.querySelector', {'nodeId': root, 'selector': 'h1'})['nodeId']
                            faces = cdp('CSS.getPlatformFontsForNode', {'nodeId': h1})['fonts']
                            glyph['paintedHeadingFonts'] = [f['familyName'] for f in faces if f['glyphCount'] > 0]
                            row['cjkGlyphProbe'] = glyph
                            if not glyph['paintedHeadingFonts'] or not glyph['nonblank'] or glyph['distinctMasks'] != 4:
                                raise ValueError('Chinese glyphs did not render distinctly; screenshot is not visual proof')
                        file = f"{path.strip('/').replace('/', '-')}-{width}.png"
                        png = base64.b64decode(json_api(session + '/screenshot'))
                        (out / file).write_bytes(png)
                        row['screenshot'] = file
                        row['imageSize'] = [int.from_bytes(png[16:20], 'big'), int.from_bytes(png[20:24], 'big')]
                        if row['imageSize'] != [width, height] or row['viewport'] != width:
                            raise ValueError('requested CSS viewport not rendered')
                        if not row['h1'] or row['rootWidth'] > row['width'] + 1 or row['bodyWidth'] > row['width'] + 1 or row['overflowingControls'] or row['loopbackLinks'] or row['offOriginResources']:
                            raise ValueError('layout/link/resource check failed; see metrics')
                        if path.endswith('/product/') and row['adjacentRepeatedHeadings']:
                            raise ValueError('adjacent repeated Product headings; see measured text')
                        if path.endswith('/try/'):
                            row['tabsToExample'] = tab_to('a[href$="#fund-vs-benchmark"]')
                            row['exampleLinkText'] = js('return document.activeElement.innerText.trim()')
                            key('Enter')
                            row['exampleHash'] = js('return location.hash')
                            if row['exampleHash'] != '#fund-vs-benchmark':
                                raise ValueError('keyboard CTA did not navigate to the free example')
                            post('/url', {'url': origin + path})
                            row['tabsToLanguage'] = tab_to('a[hreflang]')
                            key('Enter')
                            nextpath = js('return location.pathname')
                            row['keyboardLanguagePath'] = nextpath
                            expected = '/fundlix/try/' if '/zh-CN/' in path else '/fundlix/zh-CN/try/'
                            if nextpath != expected:
                                raise ValueError('keyboard language navigation did not preserve route')
                        row['status'] = 'pass'
                    except Exception as error:
                        row['status'] = 'fail'
                        receipt['errors'].append([path, width, str(error)])
        finally:
            if session:
                try:
                    json_api(session, 'DELETE')
                except Exception:
                    pass
            proc.terminate()
            origin_server.shutdown()
            origin_server.server_close()
            (out / 'receipt.json').write_text(json.dumps(receipt, indent=2, ensure_ascii=False) + '\n', encoding='utf-8')
    print(f"{sum((r.get('status') == 'pass' for r in receipt['pages']))}/{len(PAGES) * 3} candidate routes/viewports passed")
    for error in receipt['errors']:
        print(error)
    return 0 if len(receipt['pages']) == len(PAGES) * 3 and (not receipt['errors']) else 1
if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('output', type=Path)
    raise SystemExit(run(parser.parse_args().output))
