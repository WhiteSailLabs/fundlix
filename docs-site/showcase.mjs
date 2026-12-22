// The report uses the same four observations as the full browser exercise.
// Its two views differ only in the metric plotted on the vertical axis.
import { cases, examples, samplePathMetrics, feeRoute, trialRoute } from './trial-cases.mjs';
import { savingsComparison } from './retirement.mjs';

// Keep complete Chinese clauses together on narrow screens.
export const titleBreak = title => title.replace('，', '，<wbr>');

const translate = lang => (cn, en) => lang === 'zh' ? cn : en;
const percent = n => Math.round(n * 100) + '%';

function pathChart(t, downside) {
  const y = v => downside ? 20 - v * 5 : 145 - v * 5;
  const x = i => 48 + 126 * i;
  const series = examples.paths.map(values => {
    let peak = values[0];
    return values.map(value => {
      peak = Math.max(value, peak);
      return Math.round(((value / (downside ? peak : values[0])) - 1) * 100);
    });
  });
  const ticks = downside ? [0, -10, -20] : [25, 15, 5, 0];
  const lines = series.map((values, j) => {
    const points = values.map((v,i) => x(i) + ',' + y(v)).join(' ');
    return `<g class="path-${j}"><polyline pathLength="1" points="${points}"/>` +
      values.map((v,i) => `<circle cx="${x(i)}" cy="${y(v)}" r="${j ? 3.5 : 5.5}"/>`).join('') + '</g>';
  });
  const label = downside ? t('各时点相对前期高点的回撤','Drawdown from peak') : t('累计收益','Cumulative return');
  const caption = label + ' · ' + series.map((v,i) => (i ? 'B ' : 'A ') + v.join('%, ') + '%').join(' · ');
  return `<svg viewBox="0 0 444 188" role="img" aria-label="${caption}">
    ${ticks.map(v => `<path d="M48 ${y(v)}H426"/><text x="36" y="${y(v)+4}" text-anchor="end">${v}%</text>`).join('')}
    ${[t('起点','Start'), t('第 1 年','Year 1'), t('第 2 年','Year 2'), t('第 3 年','Year 3')].map((v,i) =>
      `<text x="${x(i)}" y="178" text-anchor="${i === 3 ? 'end' : 'middle'}">${v}</text>`).join('')}
    ${lines.join('')}
  </svg>`;
}

function report(lang, mascot, trial) {
  const t = translate(lang);
  const [id] = cases[lang][1];
  const metrics = examples.paths.map(samplePathMetrics);
  const panels = [false, true].map((down, j) => {
    const name = down ? t('最大回撤','Max drawdown') : t('累计收益','Total return');
    return `<div class="plot view-${j}">${pathChart(t, down)}
      <div class="legend">${metrics.map((m,i) =>
        `<span class="key-${i}">${i ? 'B' : 'A'} · ${name} <b>${down ? '−' + percent(m.drawdown) : '+' + percent(m.total)}</b></span>`
      ).join('')}</div></div>`;
  });
  return `<div class="report">
    <div class="report-head"><img width="38" height="38" src="${mascot.src}" alt="${mascot.alt}">
      <strong>${t('小翎 · 基金对比','Xiaoling · Fund comparison')}</strong><small>${t('合成示例','Synthetic')}</small></div>
    <h2>${t('同样赚了 20%，哪条路更稳？','Same 20% gain. Which fell further?')}</h2>
    <fieldset class="chart"><legend class="sr">${t('切换图表指标','Chart metric')}</legend>
      <label><input type="radio" name="metric" value="gain" checked>${t('收益走势','Return')}</label>
      <label><input type="radio" name="metric" value="drawdown">${t('回撤幅度','Drawdown')}</label>
      ${panels.join('')}
    </fieldset>
    <div class="report-foot"><span>${t('按年末数据，B 的最大回撤是 A 的两倍。','At year-end checkpoints, B fell twice as far as A.')}</span>
      <a href="${trial}#${id}">${t('核对数据','Check data')} →</a></div>
  </div>`;
}

// A decorative, non-data line field behind the report.
function contours() {
  return '<svg class="contours" viewBox="0 0 1440 600" preserveAspectRatio="none" aria-hidden="true">' +
    Array.from({length: 38}, (_,i) => `<path d="M-40 ${476+i*7}C510 ${790-i*5} 694 ${-45+i*18} 1030 ${214+i*7}S1340 ${375-i*16} 1490 ${62+i*9}"/>`).join('') + '</svg>';
}

export function welcome(lang, c, inner, prefix, starLink, link) {
  const t = translate(lang);
  const [headline, description] = c.headings[0];
  const split = headline.indexOf(lang === 'zh' ? ' AI ' : ' family ');
  return `<div class="hero">${contours()}<div class="shell hero-layout">
    <div class="pitch"><div class="eyebrow">${c.about}</div>
    <h1>${headline.slice(0,split).trimEnd()} <em>${headline.slice(split).trimStart()}</em></h1>
    <p>${description}</p>
    <div class="actions">${link('#investing-questions', t('立即体验','Try a scenario') + ' →','button primary')}
      ${starLink}</div>
    <a class="proof-link" href="${inner(2)}#${trialRoute}">${t('我的基金涨了，为什么还跑输指数？','My fund gained. Why did it lag the index?')} →</a>
    <small>${t('直接在浏览器核对合成示例，不用安装、登录或 Key。','Try a synthetic example in your browser. No install, account, or API key.')}</small></div>
    ${report(lang, {src:prefix + 'assets/xiaoling.png', alt:c.mascot}, inner(2))}
    </div></div>`;
}

function bars(rows, max) {
  return rows.map(([name, value, amount]) =>
    `<div class="measure"><span>${name}</span><strong>${value}</strong>
    <meter min="0" max="${max}" value="${amount}" aria-label="${name}">${value}</meter></div>`).join('');
}

export function scenarios(lang, trial) {
  const t = translate(lang);
  const {a,b,difference} = savingsComparison();
  const cash = cents => '¥' + (Number(cents)/100).toLocaleString('en-US');
  const gap = result => cash(result.gapCents);
  const entries = [
    [t('投资研究','Investing'), 2, t('两只基金，有多少持仓买重了？','How much do two funds overlap?'),
      t('两只基金都持有 A 和 B。按每只股票在两边较小的权重相加，重合度达到 80%。','Each fund holds stocks A and B. Add the smaller weight for each stock to find 80% overlap.'),
      t('查看持仓明细','Inspect holdings'),
      `<div class="overlap"><strong>80%</strong><span>${t('持仓重合度','Overlap')}</span></div>
       <div><b>Alpha</b><p>A 60% · B 40%</p><b>Beta</b><p>A 40% · B 60%</p></div>`],
    [t('财富规划','Savings'), 'retirement', t('停存一年，会留下多大缺口？','What does a year off saving cost?'),
      t('从 50 岁起每月存 3,000 元。第一年暂停，之后恢复，到 60 岁会少存 ' + cash(difference) + '。只计算少存的本金。','Save ¥3,000 a month from age 50. Skipping the first year leaves you ' + cash(difference) + ' behind at 60, before returns.'),
      t('逐月核对差额','Compare each month'),
      bars([[t('持续储蓄 · 养老缺口','Shortfall · steady'),gap(a),+a.gapCents],[t('停存一年 · 养老缺口','Shortfall · pause'),gap(b),+b.gapCents]],+b.gapCents)],
    [t('退休规划','Retirement'), 3, t('多工作两年，能补上养老缺口吗？','Could two more years of work close the gap?'),
      t('在这组假设下，晚两年停工，多存 7.2 万元，少支取 19.2 万元。缺口只算到 70 岁前。','Two more years add ¥72,000 in savings and avoid ¥192,000 in withdrawals. The example covers spending up to age 70.'),
      t('对照两种退休方案','Check the assumptions'),
      bars([[t('60 岁停工 · 缺口','Shortfall · stop at 60'),gap(a),+a.gapCents],[t('62 岁停工 · 缺口','Shortfall · stop at 62'),'¥0',0]],+a.gapCents)],
    [t('家庭保障','Cash buffer'), 4, t('半年没有工资，家里还剩多少钱？','Six months without pay. What’s left?'),
      t('家里有 6 万元，每月还需动用 9,000 元存款。半年后剩下 6,000 元，离预留的应急金还差 14,000 元。','Start with ¥60,000 and spend ¥9,000 of savings each month. In six months, the family is ¥14,000 below its reserve target.'),
      t('查看家庭现金流','Review cash flow'),
      bars([[t('应急金目标','Reserve target'),'¥20,000',20000],[t('六个月后余额','After six months'),'¥6,000',6000]],20000)]
  ];
  const title = t('从你关心的问题开始','Start with a question that matters to you');
  const labels = entries.map(([label],i) => `<label><input type="radio" name="topic" value="${i}"${i ? '' : ' checked'} aria-controls="scene-${i}">${label}</label>`);
  const panels = entries.map(([,index,question,answer,action,visual], i) => {
    const route = typeof index === 'number' ? cases[lang][index][0] : index;
    return `<article class="scene" id="scene-${i}"><div><small>${t('合成示例','Synthetic example')} / 0${i+1}</small>
      <h3>${question}</h3><p>${answer}</p><a href="${trial}#${route}">${action} →</a></div>
      <div class="visual">${visual}</div></article>`;
  });
  return `<section class="scenarios" id="investing-questions">
    <div class="eyebrow" id="try">Fundlix Agent</div><h2>${title}</h2>
    <fieldset class="topics"><legend class="sr">${title}</legend>${labels.join('')}${panels.join('')}</fieldset>
    <div class="extras" id="verify">${t('更多示例','More examples')}
      <a href="${trial}#${cases[lang][0][0]}">${t('基金为何跑输基准？','Why lag the benchmark?')}</a>
      <a href="${trial}#${feeRoute}">${t('沪深300基金的管理费，在哪查？','Where can I check a CSI 300 fund’s fees?')} →</a>
    </div></section>`;
}

export function ecosystem(lang, inner, link) {
  const t = translate(lang);
  const tools = [
    [7,'Fundlix Data','data', t('金融数据','Financial data'), t('查基金净值、披露持仓、美股日线与宏观指标。核对数据的日期和来源。','Check NAV, holdings, US daily prices and macro indicators with dates and sources.'),
      t('浏览数据目录','Browse the catalog'),
      '<span>NY Fed <b>SOFR</b></span><span>BLS <b>CPI-U</b></span><span>ECB <b>EUR/USD</b></span>'],
    [5,'Fundlix Eval','eval', t('Agent 评测 · 严格通过','Evaluation · Strict passes'), t('单 Agent 和双 Agent，哪个表现更好？逐题对比原答、得分和耗时。','Compare agents on the same questions. Inspect each failure and rescore saved answers.'),
      t('看 30 题实测','Explore the 30-case trial'),
      [8,10].map((n,j) => '<span>' + (j ? t('双 Agent','Pair') : t('单 Agent','Single')) +
        '<svg viewBox="0 0 120 8"><rect width="120" height="8" rx="4"/><rect width="' +
        n*4 + '" height="8" rx="4"/></svg><b>' + n + '/30</b></span>').join('')],
    [6,'Agent Engineering Suite','suite',t('研发套件 · 发布示例','Engineering · Sample release'),t('用九个独立模块梳理需求、审查代码、交接任务。按记录核对发布与故障恢复。','Choose from nine skills for specs, reviews and handoffs. Inspect release and recovery records.'),
      t('探索研发流程','Explore the workflow'),
      '<span>Web<b>✓ ' + t('已匹配','Match') + '</b></span><span>Worker<b>≠ ' + t('版本不同','Mismatch') +
      '</b></span><span>Scheduler<b>– ' + t('待核对','Unknown') + '</b></span>']
  ];
  return `<section class="open-tools" id="ecosystem">
    <div class="eyebrow">${t('开源生态','Open source')}</div><h2>${t('为开发者准备的独立工具','Independent tools for builders')}</h2>
    <p>${t('先在浏览器试，不用装包。想在自己的项目里用？按任务选一个就行，不必全装。','Try the browser example without installing anything. For your own project, pick the package for the job; you don’t need all four.')}</p>
    <div class="tool-grid">${tools.map(([target,name,slug,role,detail,action,preview]) =>
      `<a class="project" href="${inner(target)}"><span class="tool-label">${role}</span>
      <strong>${name}</strong><span class="sample sample-${slug}">${preview}</span>
      <span>${detail}</span><code>@fundlix/${slug}</code><span class="go">${action} →</span></a>`).join('')}
    </div><div class="extras">${t('想在本地用 Agent 跑一份研究报告？','Want the agent to produce a research report locally?')} <code>@fundlix/cli</code>
    ${link(inner(1)+'#capabilities', t('了解工作台与命令行','Explore the workspace and CLI')+' →')}</div></section>`;
}

export function directory(lang, guide, dataRepo, revision) {
  const t = translate(lang);
  const rows = [
    [t('中国公募与 ETF','China funds & ETFs'),t('近一个月场外单位净值、已披露持仓、ETF 前复权日线','A month of unit NAV, disclosed holdings and forward-adjusted ETF daily bars'),t('同花顺','HiThink'),'key'],
    [t('美股与 ETF','US stocks & ETFs'),t('IBM、SPY、IVV、VOO、QQQ 未复权收盘价，可双源核对','Unadjusted close for IBM, SPY, IVV, VOO and QQQ. Compare both feeds.'),'Alpha Vantage · Twelve Data','key'],
    [t('美股日线','US daily bars'),t('历史日线，限 IEX 交易所口径','Historical bars from IEX only'),'Alpaca','key'],
    [t('公司财务','Company accounts'),t('Apple 截至 2025-09-27 财年的合并营收，需提供联系信息','Apple consolidated revenue for FY ended 2025-09-27. Contact identification required.'),'SEC EDGAR','free'],
    [t('利率与通胀','Rates & inflation'),t('SOFR 隔夜利率、美国 CPI-U 未季调月度指数','SOFR and monthly US CPI-U, unadjusted'),'NY Fed · BLS','free'],
    [t('美国国债','US Treasury'),t('十年期收益率，可指定当时可见的数据版本','10-year yield with a selectable historical vintage'),'FRED · DGS10','key'],
    [t('参考汇率','Reference FX'),t('美元兑加元、欧元兑美元。后者可通过两个渠道核对同一定盘价。','USD/CAD and EUR/USD. Two channels for the same euro fixing.'),'Bank of Canada · ECB · Bundesbank','free'],
    [t('自有数据','Your data'),t('本地 JSON、历史记录和双源差额','Local JSON, historical observations and two-source differences'),t('本机文件或回调','File or callback'),'local']
  ];
  const access = {free:t('免 Key','No key'),key:t('需授权','Credentials'),local:t('本地','Local')};
  const filters = {all:t('全部','All'),...access};
  const names = [t('类别','Category'),t('可查数据','Coverage'),t('数据源','Source'),t('接入方式','Access')];
  return `<section class="section" id="coverage"><h2>${t('数据覆盖目录','Data catalog')}</h2>
    <fieldset class="catalog"><legend class="sr">${t('按接入方式筛选','Filter by access')}</legend>
    ${Object.entries(filters).map(([key,label]) => `<label><input name="access" type="radio" value="${key}"${key==='all'?' checked':''}>${label}</label>`).join('')}
    <table><thead><tr>${names.map(name=>`<th scope="col">${name}</th>`).join('')}</tr></thead>
    <tbody>${rows.map(([category,detail,provider,mode]) => `<tr class="${mode}"><th scope="row">${category}</th><td>${detail}</td><td>${provider}</td><td><span class="tag">${access[mode]}</span></td></tr>`).join('')}</tbody></table></fieldset>
    <p class="note">${t('独立数据包按各来源权限读取。Wind 仅在 Fundlix 主应用中接入。','Source permissions apply. Wind is a separate integration in the main Fundlix app.')}</p>
    <p class="actions"><a href="${guide}">${t('配置数据源','Connect a source')} ↗</a>
      <a href="${dataRepo}/blob/${revision}/API.md">TypeScript API ↗</a>
      <a href="${dataRepo}/blob/${revision}/MCP.md">MCP ↗</a></p>
    <p class="note">${t('MCP 默认离线，仅可按需开启公开 SOFR 查询。','MCP starts offline. Only public SOFR can be enabled for network access.')}</p>
    <small>This product uses the FRED® API but is not endorsed or certified by the Federal Reserve Bank of St. Louis.</small></section>`;
}

export function experiment(lang, c, root, revision) {
  const t = translate(lang);
  const [title,desc] = c.headings[5];
  const report = root + '/tree/' + revision + '/pilot/results';
  const rows = [
    [t('严格通过','Strict passes'),'8/30','10/30'],
    [t('取回原答','Answers saved'),'30/30','25/30'],
    [t('中位用时','Median time'),'2.329 s','4.819 s']
  ];
  return `<div class="intro"><div class="shell suite-intro">
    <div><div class="eyebrow">Fundlix Eval</div><h1>${titleBreak(title)}</h1><p>${desc}</p>
    <div class="actions"><a class="button primary" href="#casebook">${t('探索公开题库','Explore the casebook')} →</a>
    <a class="button" href="#offline-demo">${t('离线试用','Try it offline')}</a></div></div>
    <aside class="suite-snapshot"><small>${t('真实模型实验 · 30 道虚构金融任务','Model experiment · 30 fictional finance tasks')}</small>
    <h2>${t('多一个 Agent，值得吗？','Does a second agent pay off?')}</h2>
    <table><thead><tr><th scope="col">${t('指标','Measure')}</th><th scope="col">${t('单 Agent','Single')}</th><th scope="col">${t('双 Agent','Pair')}</th></tr></thead>
    <tbody>${rows.map(([k,a,b])=>`<tr><th scope="row">${k}</th><td>${a}</td><td>${b}</td></tr>`).join('')}</tbody></table>
    <p>${t('双 Agent 多通过 2 题，耗时中位数约为原来的 2.1 倍，还有 5 题未取回原答。样本有限，本次保留单 Agent 默认配置。','The pair passed two more cases but took 2.1× as long at the median and missed five answers. This small trial kept a single agent as the default.')}</p>
    <a href="${report}">${t('看逐题结果与方法','See results and methods')} ↗</a></aside>
    </div></div>`;
}

export function casebook(lang, root, revision) {
  const t = translate(lang);
  const file = path => root + '/blob/' + revision + '/' + path;
  const steps = [
    ['64',t('自动判分题','Rule-scored cases'), t('覆盖家庭现金流、退休、财务自由、人生选择、净值、数据来源、运行与权限。','Cover cash flow, retirement, financial independence, life events, NAV, data sources, execution and trust.')],
    ['8',t('开放复核题','Open reviews'),t('保留原答和依据，检查解释能否让读者复算。可导入外部模型评审，与人工意见分别记录。','Review the original reasoning. Import external judgments and retain human review separately.')],
    ['3 + 3 + 4',t('版本回归抽题','Regression sample'),t('3 道基础题、3 道随机题、4 道版本相关题。冻结同一组题，再比较不同 Agent 和模型。','Freeze three core, three sampled and four release-specific cases before comparing agents and models.')]
  ];
  return `<section class="section" id="casebook"><h2>${t('Fundlix 2.0 公开回归题库','Fundlix 2.0 public casebook')}</h2>
    <p>${t('这套合成题库独立于上面的 30 题实验。也可以带上自己的问题和评分规则。','These synthetic cases are separate from the 30-task study. You can also bring your own questions and rubrics.')}</p>
    <div class="cards three">${steps.map(([n,k,v])=>`<article class="card"><strong class="figure">${n}</strong><h3>${k}</h3><p>${v}</p></article>`).join('')}</div>
    <p class="actions"><a href="${file('docs/roadmap-2.0.md')}">${t('查看题库与反例','Cases and counterexamples')} ↗</a>
      <a href="${file('docs/agent-matrix.md')}">${t('设计横评实验','Compare candidates')} ↗</a>
      <a href="${file('docs/advisory-judge-pilot.md')}">${t('导入评审记录','Import judgments')} ↗</a></p></section>`;
}
