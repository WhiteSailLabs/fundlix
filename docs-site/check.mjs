import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { lstatSync, readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { copy, navOrder, slugs } from './content.mjs';
import { readingPilot } from './reading-pilot.mjs';
import { checkedIvvDisclosure, ivvEvidenceId, ivvRoute } from './ivv-disclosure.mjs';
import { cases, csi300Fees, examples, feeRoute, samplePathMetrics, trialRoute } from './trial-cases.mjs';

const root = fileURLToPath(new URL('public/', import.meta.url));
const build = fileURLToPath(new URL('build.mjs', import.meta.url));
execFileSync(process.execPath, [build, '--check'], { stdio: 'inherit' });
const base = 'https://hpoenixf.com/fundlix/';
const zh = 'zh-CN/';
const files = ['llms.txt', 'analytics.js', 'local-address.js', 'assets/fundlix-logo.svg', 'assets/xiaoling.png', 'docs.css', 'sitemap.xml', 'overview.txt', zh + 'overview.txt'];
const pages = slugs.flatMap((slug) => [slug, zh + slug]);
const expectedFiles = [...files, ...pages.map((p) => p + 'index.html')].sort();
function actualFiles(path = '') {
  return readdirSync(resolve(root, path), { withFileTypes: true }).flatMap((entry) => {
    const name = path + entry.name;
    if (entry.isDirectory()) return actualFiles(name + '/');
    assert.ok(entry.isFile(), 'nonregular output: ' + name);
    return [name];
  });
}
assert.deepEqual(actualFiles().sort(), expectedFiles, 'Public allowlist drift');
const docs = new Map(
  pages.map((page) => [page, readFileSync(resolve(root, page, 'index.html'), 'utf8')])
);
const index = readFileSync(resolve(root, 'llms.txt'), 'utf8');
assert.ok(index.startsWith('# Fundlix\n') && index.includes('Synthetic browser exercise') && index.includes('上交所公开文件'));
const indexTargets = [...index.matchAll(/^- \[[^\n]+?\]\((https:\/\/[^) ]+)\)/gm)].map((match) => match[1]);
for (const [lang, prefix] of [['en', ''], ['zh', zh]]) {
  for (const slug of slugs) assert.ok(indexTargets.includes(base + prefix + slug), 'index route: ' + prefix + slug);
  for (const [id] of cases[lang]) {
    assert.ok(indexTargets.includes(base + prefix + 'try/#' + id), 'index example: ' + prefix + id);
    assert.ok(docs.get(prefix + 'try/').includes('id="' + id + '"'));
  }
  assert.ok(indexTargets.includes(base + prefix + 'overview.txt'));
  assert.match(docs.get(prefix), /href="(?:\.\.\/)?llms\.txt"/, 'homepage links to index');
}
for (const target of ['fundlix', 'fundlix-data', 'fundlix-eval', 'agent-engineering-suite', 'fundlix/blob/main/LICENSE'])
  assert.ok(indexTargets.includes('https://github.com/hpoenixf/' + target), 'index source: ' + target);
assert.ok(indexTargets.some(u => u.startsWith('https://hpoenixf.com/fundlix-article/en/articles/')));
assert.ok(indexTargets.some(u => u.startsWith('https://hpoenixf.com/fundlix-article/articles/')));
assert.doesNotMatch(index, /<(?:script|iframe|html)\b/i);
const titleSet = new Set();
const descriptionSet = new Set();
for (const [page, html] of docs) {
  const chinese = page.startsWith(zh);
  const route = chinese ? page.slice(zh.length) : page;
  const locale = chinese ? copy.zh.language : copy.en.language;
  const peer = chinese ? route : zh + route;
  const label = base + page;
  if (route === 'product/') {
    const headings = [...html.matchAll(/<h[1-4]>([^<]+)<\/h[1-4]>/g)].map(([, value]) => value);
    const setupTitle = (chinese ? copy.zh : copy.en).optionalTitle;
    assert.ok(html.includes('<h2>' + setupTitle + '</h2>'), 'Keep the live research setup section: ' + label);
    assert.ok(!headings.some((value, n) => value === setupTitle && headings[n - 1] === value),
      'Adjacent repeated live research setup title: ' + label);
  }
  if (route === '' || route === 'try/') {
    const star = chinese ? '☆ 去 GitHub 点 Star' : '☆ Star on GitHub';
    const button = '<a href="https://github.com/hpoenixf/fundlix" class="button">' + star + '</a>';
    const main = html.split('<main id="content">')[1].split('</main>')[0];
    assert.equal(main.split(button).length - 1, 1, 'Star link in main content: ' + label);
    const scenarios = main.indexOf('id="' + (route ? trialRoute : 'investing-questions') + '"');
    assert.ok(scenarios >= 0 && (route ? main.indexOf(button) > scenarios : main.indexOf(button) < scenarios),
      'Star placement: ' + label);
  }
  const scripts = [...html.matchAll(/<script type="module" src="([^"]+)"><\/script>/g)];
  assert.deepEqual(scripts.map(([, src]) => new URL(src, label).href),
    [base + 'analytics.js', ...(route === 'try/' ? [base + 'local-address.js'] : [])], label);
  for (const [, target] of html.matchAll(/(?:href|src|action|data)="([^"]+)"/g)) {
    assert.doesNotMatch(new URL(target, label).hostname, /^(?:localhost|127\.|\[::1\])/i, label + ' must not navigate or send requests to a visitor’s local machine');
  }
  if (route === 'try/') {
    const firstCase = html.indexOf('id="' + trialRoute + '"');
    const command = html.indexOf('docker compose up --build --wait');
    const address = html.indexOf('id="workspace-url" type="text" readonly');
    assert.ok(firstCase > 0 && command > firstCase && address > command, label + ' local setup follows the no-install demo');
    assert.match(html, /id="workspace-url"[^>]*value="http:\/\/127\.0\.0\.1:19876"/);
    assert.match(html, /<label for="workspace-url">/);
    assert.match(html, /<button type="button" id="copy-workspace-url" hidden/);
    assert.match(html, /id="copy-status" role="status"/);
  }
  assert.ok(!html.includes('googletagmanager.com'), 'No direct tracker on ' + label);
  assert.ok(html.includes('<html lang="' + locale + '"'), label);
  assert.equal((html.match(/<h1>/g) ?? []).length, 1, label);
  const title = html.match(/<title>([^<]+)<\/title>/)?.[1];
  const description = html.match(/name="description" content="([^"]+)"/)?.[1];
  assert.ok(title && !titleSet.has(title), 'distinct title: ' + label);
  assert.ok(description && !descriptionSet.has(description), 'distinct description: ' + label);
  const localeCopy = chinese ? copy.zh : copy.en;
  for (const [name, value] of [['title', title], ['description', description]]) {
    assert.ok(html.includes('property="og:' + name + '" content="' + value + '"'), label + ' Open Graph ' + name);
    assert.ok(html.includes('name="twitter:' + name + '" content="' + value + '"'), label + ' share card ' + name);
  }
  const entity = JSON.parse(html.match(/<script type="application\/ld\+json">([^<]+)<\/script>/)[1]);
  assert.equal(entity.name, localeCopy.pageTitles[slugs.indexOf(route)], label + ' localized task title');
  assert.equal(entity.description, localeCopy.headings[slugs.indexOf(route)][1], label + ' structured-data description');
  titleSet.add(title);
  descriptionSet.add(description);
  assert.equal((html.match(/<link rel="canonical" /g) ?? []).length, 1, label);
  assert.equal(
    (html.match(/<link rel="alternate" hreflang="(?:en|zh-CN|x-default)"/g) ?? []).length,
    3,
    label
  );
  assert.equal((html.match(/aria-current="page"/g) ?? []).length, 1, label);
  const navs = [...html.matchAll(/<nav class="nav"[^>]*>([\s\S]*?)<\/nav>/g)];
  assert.equal(navs.length, 1, label + ' primary navigation');
  const ids = [...html.matchAll(/ id="([^"]+)"/g)].map(m => m[1]);
  assert.equal(ids.length, new Set(ids).size, label + ' unique anchors');
  for (const [, target] of html.matchAll(/(?:popovertarget|aria-controls)="([^"]+)"/g))
    assert.ok(ids.includes(target), label + ' missing control target: ' + target);
  const tabs = [...navs[0][1].matchAll(/<a\s+([^>]+)>/g)].map(([, attributes]) => {
    const href = attributes.match(/\bhref="([^"]+)"/)?.[1];
    assert.ok(href, label + ' product tab destination');
    const destination = new URL(href, label).href;
    assert.equal(
      /\baria-current="page"/.test(attributes),
      destination === label,
      label + ' current product tab: ' + destination
    );
    return destination;
  });
  const expectedTabs = navOrder.map((index) => base + (chinese ? zh : '') + slugs[index]);
  assert.deepEqual(tabs, expectedTabs, label + ' product destinations and order');
  assert.ok(html.includes('<link rel="canonical" href="' + label + '">'), label);
  assert.ok(html.includes('hreflang="en" href="' + base + route + '"'), label);
  assert.ok(html.includes('hreflang="zh-CN" href="' + base + zh + route + '"'), label);
  assert.ok(html.includes('hreflang="x-default" href="' + base + route + '"'), label);
  assert.ok(html.includes('property="og:url" content="' + label + '"'), label);
  assert.ok(html.includes('property="og:image" content="' + base + 'assets/xiaoling.png"'), label);
  assert.ok(!html.includes('noindex'), label);
  if (route === '') {
    const picker = html.split('<section class="open-tools" id="ecosystem">')[1]?.split('</section>')[0] ?? '';
    for (const pkg of ['cli', 'data', 'eval', 'suite'])
      assert.equal(picker.split('<code>@fundlix/' + pkg + '</code>').length - 1, 1, label + ' package picker: ' + pkg);
    const overview = readFileSync(resolve(root, page, 'overview.txt'), 'utf8');
    const localized = chinese ? copy.zh : copy.en;
    assert.ok(html.includes('<a href="overview.txt">'), label + ' directs readers to plain text');
    assert.ok(html.includes('<link rel="alternate" type="text/plain" href="' + label + 'overview.txt">'), label);
    assert.ok(overview.startsWith('Fundlix · ' + localized.headings[0][0] + '\n'), label + ' text title');
    assert.ok(overview.includes('\n' + localized.headings[0][1] + '\n'), label + ' text description');
    assert.ok(overview.includes('\n' + localized.demoLine + '\n' + localized.limits + '\n'), label + ' text limits');
    for (const slug of ['try/', 'data/', 'eval/', 'suite/', 'roadmap/'])
      assert.ok(overview.includes(label + slug + '\n'), label + ' text links: ' + slug);
    assert.ok(!/<\/?[a-z]/i.test(overview), label + ' overview is plain text');
    const images = [...html.matchAll(/<img\s+([^>]+)>/g)];
    const mascot = images.filter(([, attributes]) => {
      const src = attributes.match(/(?:^|\s)src="([^"]+)"/)?.[1];
      return src && new URL(src, label).href === base + 'assets/xiaoling.png';
    });
    assert.equal(mascot.length, 1, label + ' mascot image');
    const alt = mascot[0][1].match(/(?:^|\s)alt="([^"]*)"/)?.[1];
    const expected = (chinese ? copy.zh.mascot : copy.en.mascot).replace(
      /[&<>"']/g,
      (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]
    );
    assert.ok(alt?.trim(), label + ' mascot alt is empty or missing');
    assert.equal(alt, expected, label + ' localized mascot alt');
  }
  let hasPeer = false;
  for (const match of html.matchAll(/\bhref="([^"]+)"/g)) {
    const href = match[1];
    if (/^https?:\/\//.test(href) && !href.startsWith(base)) continue;
    const next = new URL(href, label);
    assert.ok(next.href.startsWith(base), href + ' left deployment mount');
    const target = next.pathname.slice('/fundlix/'.length);
    const file = target + (target.endsWith('/') || target === '' ? 'index.html' : '');
    assert.ok(lstatSync(resolve(root, file)).isFile(), page + ' -> ' + href);
    if (next.hash)
      assert.ok(
        docs.get(target)?.includes('id="' + decodeURIComponent(next.hash.slice(1)) + '"'),
        page + ' -> ' + href
      );
    if (target === peer && !/^https?:\/\//.test(href)) hasPeer = true;
  }
  assert.ok(hasPeer, label + ' has a relative language switch');
  if (route === '' || route === 'try/') {
    for (const id of ['try', 'verify', 'operate', 'limits'])
      assert.ok(html.includes('id="' + id + '"'), label);
  }
}

for (const prefix of ['', zh]) {
  const hasLink = (html, page, exact) =>
    [...html.matchAll(/\bhref="([^"]+)"/g)].some(([, href]) => new URL(href, base + page).href === exact);
  const data = docs.get(prefix + 'data/');
  for (const fragment of ['npm install --save-exact @fundlix/data@1.3.0', 'https://www.npmjs.com/package/@fundlix/data', 'https://github.com/hpoenixf/fundlix-data', 'npx fundlix-data --example', '--source rows.json --from', 'boc-usd-cad --on', 'check-eur-usd --on', 'id="custom-source"'])
    assert.ok(data.includes(fragment), prefix + ' data page: ' + fragment);
  assert.doesNotMatch(data, /尚未发布到 npm|public release pending|fundlix-data-0\.1\.0\.tgz/);
  for (const route of ['', 'product/']) {
    const block = docs.get(prefix + route).match(/id="ecosystem">([\s\S]*?)<\/section>/)?.[1];
    assert.ok(block);
    // A user's task must lead to the matching guide in the same language.
    const projectLinks = [...block.matchAll(/<a class="project" href="([^"]+)">([\s\S]*?)<\/a>/g)];
    const homeTools = [
      ['Fundlix Data', 'data/'],
      ['Fundlix Eval', 'eval/'],
      ['Agent Engineering Suite', 'suite/']
    ];
    assert.equal(projectLinks.length, route ? 4 : 3);
    for (const [packageName, guide] of route ? [
      ['@fundlix/cli', 'product/#capabilities'],
      ['@fundlix/data', 'data/'],
      ['@fundlix/eval', 'eval/'],
      ['@fundlix/suite', 'suite/']
    ] : homeTools) {
      const cards = projectLinks.filter(([, , label]) => label.includes(packageName));
      assert.equal(cards.length, 1, prefix + route + ' task card for ' + packageName);
      assert.equal(new URL(cards[0][1], base + prefix + route).href, base + prefix + guide);
    }
    for (const slug of ['data/', 'product/', 'eval/', 'suite/'])
      assert.ok(hasLink(block, prefix + route, base + prefix + slug + (slug === 'product/' ? '#capabilities' : '')), prefix + route + ' project link ' + slug);
  }
  assert.ok(data.indexOf('id="coverage"') < data.indexOf('id="install"'));
  assert.match(data, /id="coverage"[\s\S]+HiThink|id="coverage"[\s\S]+同花顺/);
  for (const [mode, size] of [['local', 1], ['key', 4], ['free', 3]]) {
    assert.ok(data.includes('name="access" type="radio" value="' + mode + '"'));
    assert.equal(data.split('<tr class="' + mode + '">').length - 1, size);
  }
  for (const source of ['IEX', 'Alpaca', 'EDGAR', 'DGS10', 'SOFR', 'CPI-U', 'MCP.md', 'Wind'])
    assert.ok(data.includes(source), 'coverage: ' + source);
  const evalPage = prefix + 'eval/';
  const productPage = prefix + 'product/';
  const suitePage = prefix + 'suite/';
  const evalHtml = docs.get(evalPage);
  const productHtml = docs.get(productPage);
  const firstProductAction = productHtml.match(/<main[^>]*>[\s\S]*?class="actions"><a href="([^"]+)"/)?.[1];
  assert.equal(firstProductAction, '#fee-source', productPage + ' starts with an in-page fee source');
  for (const id of ['fee-source', 'synthetic-report', 'report-receipt']) assert.ok(productHtml.includes('id="' + id + '"'));
  assert.doesNotMatch(productHtml, /<img[^>]+fundlix-report-readback\.gif/);
  assert.ok(!productHtml.includes('#ivv-disclosure'), productPage + ' does not send first-time readers to IVV');
  assert.ok(hasLink(productHtml, productPage, csi300Fees.source));
  for (const id of ['fund-vs-benchmark', 'retirement-two-years']) {
    assert.ok(hasLink(productHtml, productPage, base + prefix + 'try/#' + id));
    assert.ok(docs.get(prefix + 'try/').includes('id="' + id + '"'));
  }
  assert.ok(productHtml.includes('id="report-execution"') && productHtml.includes('read_pdf_page') && productHtml.includes('accounting basis mismatch'));
  assert.ok(evalHtml.includes('id="pilot-limits"') && evalHtml.includes('5.167 s') && evalHtml.includes('33.682 s') && evalHtml.includes('phase-one-results.test.mjs'));
  for (const page of [evalHtml, productHtml]) {
    const footer = page.split('<footer class="foot">')[1].split('</footer>')[0];
    for (const url of ['https://github.com/hpoenixf"', 'https://github.com/hpoenixf/fundlix/blob/main/LICENSE"', 'https://github.com/hpoenixf/fundlix/issues"'])
      assert.ok(footer.includes('href="' + url), 'Page footer: ' + url);
  }
  const readingPage = prefix + 'reading/';
  const pilot = docs.get(readingPage).split('id="four-article-pilot"')[1]?.split('</section>')[0];
  assert.ok(pilot, readingPage + ' four bounded follow-ups');
  assert.equal(new Set(readingPilot.map(row => row.slug)).size, 4);
  for (const row of readingPilot) {
    const localPage = prefix + slugs[row.page];
    const article = 'https://hpoenixf.com/fundlix-article/' + (prefix ? '' : 'en/') + 'articles/' + row.slug;
    assert.ok(hasLink(pilot, readingPage, article) && hasLink(pilot, readingPage, base + localPage + '#' + row.anchor));
    assert.ok(docs.get(localPage).includes('id="' + row.anchor + '"'), 'pilot destination must exist: ' + row.anchor);
  }
  const suiteHtml = docs.get(suitePage);
  for (const fragment of ['npm install --save-exact @fundlix/eval@0.5.0', 'npx fundlix-eval pilot demo', 'npx fundlix-eval batch demo demo-cli-batch', 'href="https://www.npmjs.com/package/@fundlix/eval"'])
    assert.ok(evalHtml.includes(fragment), evalPage + ' missing ' + fragment);
  assert.ok(evalHtml.indexOf('id="casebook"') < evalHtml.indexOf('id="offline-demo"'));
  for (const fact of ['>8/30<','>10/30<','>25/30<','>2.329 s<','>4.819 s<','>64<','>8<','3 + 3 + 4','/v0.5.0/pilot/results','/docs/roadmap-2.0.md','/docs/agent-matrix.md'])
    assert.ok(evalHtml.includes(fact), evalPage + ' study and casebook: ' + fact);
  assert.ok(suiteHtml.indexOf('id="module-guide"') < suiteHtml.indexOf('id="quick-demo"'));
  const suiteRoot = 'https://github.com/hpoenixf/agent-engineering-suite';
  for (const id of ['quick-demo', 'module-guide', 'suite-roadmap', 'suite-commands', 'release-example'])
    assert.equal(suiteHtml.split('id="' + id + '"').length - 1, 1, suitePage + ' unique ' + id);
  for (const name of ['architecture', 'grilling', 'spec-flow', 'history', 'code-review', 'roadmap', 'maturity', 'workflow', 'docs-maintenance'])
    assert.ok(hasLink(suiteHtml, suitePage, suiteRoot + '/blob/main/skills/aes-' + name + '/SKILL.md'), name);
  assert.ok(hasLink(suiteHtml, suitePage, suiteRoot + '/issues/3'));
  assert.ok(hasLink(productHtml, productPage, base + suitePage + '#suite-commands'));
  assert.ok(hasLink(docs.get(prefix + 'roadmap/'), prefix + 'roadmap/', base + suitePage + '#suite-roadmap'));
  for (const command of ['work', 'release', 'incident', 'recovery'])
    assert.ok(suiteHtml.includes('>' + command + '</span>'), suitePage + ' ' + command);
  for (const directory of ['work-overlap', 'release-evidence', 'ops', 'contribution-availability', 'review-wait'])
    assert.ok(hasLink(suiteHtml, suitePage, suiteRoot + '/tree/main/examples/' + directory));
  for (const expected of ['fundlix-1.4.4.json', 'report-42', 'retryAuthorized', 'different-revision', 'not-observed'])
    assert.ok(suiteHtml.includes(expected), suitePage + ' missing ' + expected);
  assert.ok(suiteHtml.includes('evidence lint') && suiteHtml.includes('1.1') && suiteHtml.includes('structuralOnly'));
  assert.ok(data.includes('fundlix-data/issues/7') && data.includes('fundlix-data/blob/v1.3.0/RELEASE.md'));
  assert.ok(evalHtml.includes('npx fundlix-eval</code>'));
  assert.ok(evalHtml.includes('fundlix-eval/blob/v0.5.0/docs/cli' + (prefix ? '.zh-CN' : '') + '.md#'));
  assert.ok(evalHtml.includes('npm run demo:batch'), evalPage + ' runnable offline sample');
  assert.ok(evalHtml.includes('result.md') && evalHtml.includes('result.json'), evalPage + ' what to open');
  assert.ok(evalHtml.includes('href="https://github.com/hpoenixf/fundlix-eval"'), evalPage + ' public Eval');
  for (const id of ['offline-demo', 'real-runs', 'not-live', 'companions'])
    assert.ok(evalHtml.includes('id="' + id + '"'), evalPage + ' status boundary: ' + id);
  assert.ok(
    hasLink(evalHtml, evalPage, base + suitePage),
    evalPage + ' links to the Suite example in its own language'
  );
  assert.ok(
    hasLink(productHtml, productPage, base + evalPage),
    productPage + ' links back to the matching Eval'
  );
  assert.ok(productHtml.includes('id="developer-suite"'), productPage + ' Suite entry');
  assert.ok(
    hasLink(productHtml, productPage, base + suitePage) &&
      hasLink(docs.get(prefix), prefix, base + suitePage) &&
      hasLink(suiteHtml, suitePage, base + evalPage),
    suitePage + ' discoverable from home and product; links to Eval in its own language'
  );
  assert.ok(
    suiteHtml.includes('node bin/agent-engineering-suite.mjs demo') &&
      suiteHtml.includes('href="https://github.com/hpoenixf/agent-engineering-suite"') &&
      suiteHtml.includes('href="https://github.com/hpoenixf/agent-engineering-suite/blob/main/docs/npm-preview.md"'),
    suitePage + ' runnable source demo, public repo and local package preview guide'
  );
  assert.match(suiteHtml, /npx @fundlix\/suite@\d+\.\d+\.\d+ demo/, suitePage + ' pinned public npm demo');
  assert.ok(!/\bnpx\s+(?:-y\s+)?agent-engineering-suite\b/.test(suiteHtml), suitePage);
}

const localFile = (path) => fileURLToPath(new URL('../' + path, import.meta.url));
const comparison = JSON.parse(execFileSync(process.execPath, [
  localFile('src/etf-compare-cli.mjs'),
  '--left', localFile('fixtures/etf-compare/alpha.json'),
  '--right', localFile('fixtures/etf-compare/beta.csv'),
  '--start', examples.dates[0],
  '--end', examples.dates[1]
], { encoding: 'utf8' }));
assert.deepEqual(
  [comparison.returns.status, comparison.returns.left, comparison.returns.right, comparison.returns.difference],
  ['ok', 0.08, 0.03, 0.05],
  'default examples must still match the provider-free CLI fixture'
);
assert.deepEqual([comparison.holdings.status, comparison.holdings.value], ['ok', 8000]);
assert.deepEqual(examples.paths.map(samplePathMetrics), [{ total: 0.2, drawdown: 0.1 }, { total: 0.2, drawdown: 0.2 }]);

const retirementBase = {
  schemaVersion: 'retirement-gap@1', currency: 'CNY',
  annualNetReturnBps: 0, annualInflationBps: 0,
  currentAge: 50, planThroughAge: 70,
  availableRetirementPrincipal: '180000.00',
  monthlySaving: '3000.00', monthlySpending: '8000.00',
  pension: { kind: 'specified', startsAtAge: 65, monthlyAmount: '3000.00' }
};
for (const [age, projected, required, gap] of [
  [60, '54000000', '78000000', '24000000'],
  [62, '61200000', '58800000', '0']
]) {
  const result = JSON.parse(execFileSync(process.execPath, [
    localFile('src/finance/planning/retirement-gap-cli.mts'), '--input', '-'
  ], { encoding: 'utf8', input: JSON.stringify({ ...retirementBase, stopWorkAge: age }) }));
  assert.deepEqual([result.projectedPrincipalCents, result.requiredPrincipalCents, result.gapCents],
    [projected, required, gap], 'retirement age ' + age + ' reproduces the website table');
}

// Read back the numbers a visitor actually sees against the existing career-break CLI.
// Each option changes only the reserve floor; no separate website calculation.
const careerInput = JSON.parse(readFileSync(localFile('fixtures/wealth-life/career-break.json'), 'utf8'));
assert.equal(careerInput.floorCents, 3000000);
const careerPages = ['try/', 'zh-CN/try/'].map((page) => {
  const ex = docs.get(page).match(/<details id="career-break"><summary>[^<]+<\/summary>([\s\S]*?)<\/details>/);
  assert.ok(ex?.[1].includes('fixtures/wealth-life/career-break.json'), page + ' shows the inputs');
  return [...ex[1].matchAll(/<tr><th scope="row">([^<]+)<\/th><td>([^<]+)<\/td><td>([^<]+)<\/td><\/tr>/g)]
    .map((row) => row.slice(1).flatMap((s) => (s.match(/[0-9][0-9,]*/g) ?? []).map((v) => Number(v.replaceAll(',', '')))));
});
const expectedCareerRows = [];
for (const [floorCents, failingConstraint] of [[careerInput.floorCents, 'retirement-gap'], [4200000, 'cash-floor']]) {
  const plan = JSON.parse(execFileSync(process.execPath, [localFile('src/finance/planning/career-break-cli.mts'), '-'],
    { encoding: 'utf8', input: JSON.stringify({ ...careerInput, floorCents }) }));
  assert.equal(plan.status, 'bounded');
  assert.deepEqual(plan.firstFailure.failed, [failingConstraint]);
  expectedCareerRows.push([floorCents / 100, plan.maxMonths, plan.firstFailure.months,
    Number(plan.firstFailure.remainingCashCny), Number(plan.firstFailure.gapIncreaseCents) / 100]);
}
for (const rows of careerPages) assert.deepEqual(rows, expectedCareerRows, 'Career-break table matches both actual limits');

const publicIvv = checkedIvvDisclosure();
for (const [home, trial, readme] of [
  ['', 'try/', 'README.md'],
  ['zh-CN/', 'zh-CN/try/', 'README.zh-CN.md']
]) {
  const homeHtml = docs.get(home);
  const trialHtml = docs.get(trial);
  const proofLink = homeHtml.match(/class="proof-link" href="([^"]+)"/)?.[1];
  assert.ok(proofLink, home + ' hero proof link');
  assert.equal(
    new URL(proofLink, base + home).href,
    base + trial + '#' + trialRoute,
    home + ' hero links directly to the localized no-setup fund comparison'
  );
  for (const id of ["proof", "weights", "partial", "receipt"]) {
    assert.ok(trialHtml.includes('id="' + id + '"'));
    assert.ok(trialHtml.includes('class="proof-panel proof-' + id + '"'));
  }
  const partial = trialHtml.split('class="proof-panel proof-partial"')[1].split("</article>")[0];
  assert.ok(!partial.includes("80%") && partial.includes("20 − 10 = 10"));
  assert.ok(homeHtml.includes('href="#investing-questions" class="button primary"'));
  assert.ok(homeHtml.includes(trial + '#' + trialRoute));
  for (const label of ['+20%', '−10%', '−20%', '¥240,000', '¥276,000', '¥14,000'])
    assert.ok(homeHtml.includes(label) || (label === '¥14,000' && homeHtml.includes('14,000 元')), home + label);
  assert.equal(homeHtml.split('name="metric"').length - 1, 2);
  assert.equal(homeHtml.split('name="topic"').length - 1, 4);
  assert.ok(homeHtml.includes(trial + '#retirement'));
  const localizedCases = cases[home ? 'zh' : 'en'];
  const homeCards = homeHtml.match(/id="investing-questions">([\s\S]*?)<\/section>/)?.[1];
  assert.ok(homeCards);
  assert.equal((homeCards.match(/<article class="scene"/g) ?? []).length, 4);
  assert.doesNotMatch(homeHtml, /\bIVV\b|href="[^"]*#proof"/i, home + ' home does not direct newcomers to the archived fee example');
  assert.ok(homeCards.includes(trial + '#' + feeRoute), home + ' links to the localized CSI 300 fee disclosure');
  const archiveAt = trialHtml.indexOf('id="advanced-evidence"');
  assert.ok(archiveAt > trialHtml.indexOf('id="limits"'), trial + ' advanced reference comes after the beginner experience');
  const beginner = trialHtml.slice(0, archiveAt);
  const jump = beginner.match(/<nav class="jump"[^>]*>([\s\S]*?)<\/nav>/)?.[1];
  assert.ok(jump?.startsWith('<a href="#' + trialRoute + '"') && jump.includes('href="#' + feeRoute + '"'), trial + ' leads with the fund comparison and local fees');
  assert.doesNotMatch(beginner, /\bIVV\b|href="#proof"/i, trial + ' no US ticker as a beginner entry');
  assert.ok(trialHtml.slice(archiveAt).includes('id="' + ivvRoute + '"'), trial + ' historical filing remains addressable in the advanced reference');
  const trialSections = localizedCases.map(([id]) => {
    const html = trialHtml.match(new RegExp('<section class="section" id="' + id + '">([^]*?)</section>'))?.[1];
    assert.ok(html, trial + ' trial section ' + id);
    if (id !== feeRoute) assert.ok(homeHtml.includes(trial + '#' + id), trial + ' home links to ' + id);
    assert.doesNotMatch(html, /<(?:form|input|iframe|script)\b|\bfetch\(/, trial + ' static example ' + id);
    return html;
  });
  assert.match(trialSections[0], /3%/);
  assert.match(trialSections[0], /8%/);
  assert.match(trialSections[1], /<td>20%<\/td><td>20%<\/td>/);
  assert.match(trialSections[1], /<td>10%<\/td><td>20%<\/td>/);
  assert.match(trialSections[2], /80%/);
  assert.match(trialSections[2], /https:\/\/indexes\.nasdaqomx\.com\/docs\/Methodology_NDX\.pdf#page=1/);
  assert.match(trialSections[3], home ? /61\.2 万[\s\S]*58\.8 万/ : /612,000[\s\S]*588,000/);
  assert.match(trialSections[4], /14,000/);
  assert.ok(trialHtml.includes('id="more-browser-examples"') && trialHtml.includes('href="#' + feeRoute + '"'));
  const fundFees = trialSections[5];
  assert.ok(fundFees.includes('https://www.sse.com.cn/disclosure/fund/announcement/c/new/2026-11-24/510300_20261124_2XJH.pdf#page=3'));
  assert.match(fundFees, /510300[\s\S]*2026-11-24/);
  assert.match(fundFees, /(?:管理费|Management fee)<\/th><td>0\.15%<\/td>/);
  assert.match(fundFees, /(?:托管费|Custody fee)<\/th><td>0\.05%<\/td>/);
  assert.doesNotMatch(fundFees, /0\.20%/);
  assert.ok(trialHtml.includes('href="#' + ivvRoute + '"'), trial + ' keeps the advanced IVV entry');
  const readmeIntro = readFileSync(new URL('../' + readme, import.meta.url), 'utf8').split(/^## /m)[0];
  assert.ok(readmeIntro.includes('](' + base + trial + '#' + trialRoute + ')'), readme + ' opens the localized beginner fund comparison');
  assert.doesNotMatch(readmeIntro, /\bIVV\b|#ivv-disclosure/i, readme + ' keeps the archived fee example out of the introduction');
  assert.ok(trialHtml.includes('href="#' + ivvEvidenceId + '"'), trial + ' fee links to exact row');
  const exactRow = trialHtml.match(
    new RegExp('<tr id="' + ivvEvidenceId + '" tabindex="-1">([^]*?)</tr>')
  )?.[1];
  assert.ok(exactRow?.includes('<td>0.03%</td>'), trial + ' original total amount');
  assert.ok(
    exactRow?.includes('Total Annual Fund Operating Expenses'),
    trial + ' original line label'
  );
  assert.ok(!exactRow?.includes('Management Fee'), trial + ' target is not management fee');
  assert.ok(
    trialHtml.includes(
      publicIvv.sourceUrl + '#:~:text=Total%20Annual%20Fund%20Operating%20Expenses'
    )
  );
  assert.ok(trialHtml.includes(publicIvv.excerptSha256), trial + ' same frozen excerpt');
  assert.ok(!trialHtml.includes('<td>0.07%</td>'), trial + ' synthetic fee must not be published');
}
const sitemap = readFileSync(resolve(root, 'sitemap.xml'), 'utf8');
const locs = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => match[1]);
assert.deepEqual(locs.sort(), pages.map((page) => base + page).sort());
for (const loc of sitemap.matchAll(/<url>(.*?)<\/url>/g)) {
  const slug = loc[1]
    .match(/<loc>([^<]+)<\/loc>/)[1]
    .slice(base.length)
    .replace(/^zh-CN\//, '');
  assert.ok(loc[1].includes('hreflang="en" href="' + base + slug + '"'));
  assert.ok(loc[1].includes('hreflang="zh-CN" href="' + base + zh + slug + '"'));
  assert.ok(loc[1].includes('hreflang="x-default" href="' + base + slug + '"'));
}
const brandRoot = fileURLToPath(new URL('../docs/assets/brand/', import.meta.url));
function readApprovedAsset(name) {
  const output = readFileSync(resolve(root, 'assets', name));
  const approved = readFileSync(resolve(brandRoot, name));
  assert.ok(output.equals(approved), 'Public asset differs from approved source: ' + name);
  return output;
}
const png = readApprovedAsset('xiaoling.png');
assert.equal(png.readUInt32BE(16), 1254);
assert.equal(png.readUInt32BE(20), 1254);
assert.match(
  readApprovedAsset('fundlix-logo.svg').toString('utf8'),
  /<title[^>]*>Fundlix<\/title>/
);
console.log(
  pages.length + ' canonical pages, ' + expectedFiles.length +
    ' allowlisted files, reciprocal locales, plain-text overviews, nested links, Data, Eval and Suite, legacy anchors, sitemap and assets verified'
);
