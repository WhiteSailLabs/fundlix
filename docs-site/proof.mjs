import { checkedIvvDisclosure, feePercentage } from './ivv-disclosure.mjs';

export function proof(lang) {
  const t = (zh, en) => lang === 'zh' ? zh : en;
  const { filingDate, cited, sourceUrl } = checkedIvvDisclosure();
  const fee = feePercentage(cited.bps);
  const deliveryCheck = 'https://github.com/hpoenixf/fundlix/blob/fe2ee95ed27893ec3f5549cb828fa947651f2c07/test/schedule-delivery-adapter-contract.test.mjs#L71-L166';
  const tabs = [
    ['proof', t('查费率','Check fees')],
    ['weights', t('缺持仓','Missing data')],
    ['receipt', t('断线后','Lost receipt')]
  ];
  const panel = (key, question, guess, result, reason, more) => `
    <article class="proof-panel proof-${key}">
      <h3>${question}</h3>
      <div class="proof-pair">
        <div><small>${t('常见误判 · 手写示例','Common mistake · illustrative')}</small><p>${guess}</p></div>
        <div><small>${t('核对结果','After checking')}</small><strong>${result}</strong><p>${reason}</p></div>
      </div>${more}
    </article>`;
  const overlap = (partial) => panel(partial ? 'partial' : 'weights',
    t('两只基金买重了多少？','How much do the funds overlap?'),
    t('两只基金都有 A，重合度就是 100%。','Both funds own A, so they overlap completely.'),
    partial ? t('无法确定','Unknown') : '80%',
    partial
      ? t('Beta 只披露了 A 的 40%。其余持仓未知，不能当成零。','Only A at 40% is visible for Beta. Unreported positions cannot be treated as zero.')
      : t('A 取 60% 和 40% 的较小值，B 取 40% 和 60% 的较小值。合计 40% + 40%。','Take the smaller weight for each holding. A contributes min(60%, 40%) and B min(40%, 60%).'),
    `<p>${t('合成样本 · 2026-10-31 · 年费率差仍可算，20 − 10 = 10 个基点。','Synthetic · 2026-10-31 · Annual fee difference remains 20 − 10 = 10 basis points.')}</p>
    <a href="#${partial ? 'weights' : 'partial'}">${partial ? t('恢复完整持仓','Restore full holdings') : t('隐藏 Beta 的其余持仓','Hide the rest of Beta')} →</a>
    · <a href="#fund-holdings-overlap">${t('核对完整样本','Full example')}</a>`);
  return `<section class="proof-box">
    ${[...tabs, ['partial']].map(([id]) => `<span id="${id}" tabindex="-1"></span>`).join('')}
    <h2>${t('三道题，核对 AI 的判断','Three ways to check an AI answer')}</h2>
    <nav aria-label="${t('选择核对题','Choose a case')}">${tabs.map(([id,label],i) =>
      `<a href="#${id}">0${i+1} ${label}</a>`).join('')}</nav>
    ${panel('proof', t('IVV 的管理费还要再加一次吗？','Should you add IVV’s management fee again?'),
      t('管理费和总费用各算一次，合计 0.06%。','Add the management fee to total expenses for 0.06%.'),
      fee, t('年度运营费用合计已包含管理费。再加一次就重复了。','Total annual operating expenses already include the management fee.'),
      `<p>IVV · SEC · ${filingDate} · <a href="#ivv-total-expenses">${t('对照表中三行','Check all three rows')}</a> · <a href="${sourceUrl}">${t('打开原始披露','Open the filing')} ↗</a></p>
      <details><summary>${t('这张表能算出投资收益吗？','Can this table tell me my return?')}</summary>
      <p>${t('不能。表中没有期初和期末净值或成交价。计算净值收益不能拿收盘价补缺，还要核对日期、币种和分红处理。','No. Starting and ending values are missing. Keep NAV and closing prices separate and check dates, currency and distributions.')}</p></details>`)}
    ${overlap(false)}${overlap(true)}
    ${panel('receipt', t('邮件发出后断线，要重发吗？','The connection dropped. Send again?'),
      t('没收到回执，说明发送失败，马上重发。','No receipt means failure. Send again immediately.'),
      t('送达未知','Delivery unknown'),
      t('模拟：有 1 次投递尝试，未收到送达回执。原报告仍保留，不自动重发。先查服务商记录。','Simulation · One delivery attempt, no delivery receipt. Keep the original report and do not resend automatically. Check provider records first.'),
      `<details><summary>${t('核对本地合约测试','Check the local contract test')}</summary>
      <p>${t('这是用假传输跑的本地测试，不发邮件，也不验证线上重启。第一次检查记录','This local test uses a fake transport. It sends no email and does not verify a production restart. The first check records')} <code>delivery_unknown</code>${t('；下一次检查仍不重发。测试核对的是原报告摘要与一次传输调用，不是收件人已收到。','; the next check does not resend. The test verifies the original report digest and one transport call, not that a recipient received mail.')}</p>
      <p><a href="${deliveryCheck}">${t('查看固定版本的断言','Read the assertions at a fixed commit')}</a></p>
      <code>node --test --test-name-pattern='^service retains' test/schedule-delivery-adapter-contract.test.mjs</code></details>`)}
  </section>`;
}
