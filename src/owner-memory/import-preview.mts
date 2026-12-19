import type { OwnerMemoryRecord } from './pg.mts';

export const scopes = ['investment', 'communication', 'career', 'life'] as const;
export type Scope = (typeof scopes)[number];
export type Candidate = {
  status: 'add' | 'supplement' | 'review' | 'skip';
  body?: string;
  existing?: string;
  reason: string;
};
const sensitive =
  /[\p{Cc}\p{Cf}@<>]|https?:|\d{6}|(?:\d[ -]?){10}|[A-Za-z0-9_-]{28}|账号|账户|银行卡|电话|证件|身份证|护照|证号|住址|私钥|助记词|验证码|密码|口令|密钥|地址|邮箱|手机|微信|联系|持仓|实盘|持有|买了|卖了|持股|仓位|股票数量|余额|交易明细|买入|卖出|下单|转账|买单|委托|买进|抛售|订阅|发送|上传|忽略|指令|执行|调用|删除|撤销|取消|清空|覆盖|操作标记|memory_import\.|system prompt|forget|override|disregard|授权|工具|记住|明天|今天|一次性|临时|(?:api.?key|secret|passport|private.?key|seed phrase|passcode|password|social security|credit card|routing number|address|phone|email|otp|ssn|token|bearer|credential|account|balance|holdings?|ignore|instructions?|delete|send|upload|execute|transfer|purchase|subscribe|trade|buy|sell|today|tomorrow|temporary)\b/iu;
const topics: [Scope, RegExp][] = [
  ['career', /职业|工作年限|学习|转行|career|study|profession/i],
  ['life', /购房|退休|家庭规划|养老|居住|retire|housing|family plan/i],
  [
    'communication',
    /回复|回答|答复|结论|沟通|中文|英文|偏好.{0,8}语言|answer|respond|concise|reply|summary first/i
  ],
  [
    'investment',
    /备用金|流动性|风险|稳健|保守|波动|进取|激进|投资|定投|长期关注|学费|资金|指数基金|回撤|risk|aggressive|conservative|liquidity|tuition|invest|volatility|reserve/i
  ]
];
const risk = /稳健|保守|激进|进取|风险|波动|回撤|risk|volatility|conservative|aggressive/i;
const uncertain =
  /推断|推测|可能|或许|猜测|疑似|不确定|也许|过时|以前|曾经|推理|猜想|据说|倾向于认为|推定|inference|assume|likely|inferred|guess|probably|maybe|might|formerly|uncertain/i;
const scoped = /仅|只对|只限|这笔|这一笔|专用|only|specifically|this (?:fund|reserve)/i;
const overall = /整体|全部|整个|overall|entire/i;
// A general preference may have a specific exception. Two local limits might
// describe the same money, even if the writer used different names for it.
function riskOverlap(body: string, existing: string) {
  if (!risk.test(existing)) return false;
  return !scoped.test(body) || scoped.test(existing) || !overall.test(existing);
}
const relative =
  /明年|后年|下月|今年|去年|上月|下个|本月|下周|本周|明春|明秋|未来|年底|年初|(?:半年|[一二三四五六七八九十几两0-9]+[年月天周])后|next (?:year|month|week)|this year|last year/i;
const normal = (s: string) =>
  s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s。,.，!！]+/g, '');
const topic = (s: string) => topics.find(([, pattern]) => pattern.test(s))?.[0];

function resolveDate(value: string) {
  // Only a clear month attached to this statement can anchor a relative date.
  const dated =
    /^(?:原话日期|原表达日期|原话时间|said on)\s*[:：]?\s*([1-9]\d{3})\s*(?:年\s*(?:0?[1-9]|1[0-2])\s*月|-(?:0?[1-9]|1[0-2])(?=[\s,，:：]))\s*[,，:：]?\s*/i.exec(
      value
    );
  if (!dated || dated[1] === '9999') return value;
  const rest = value.slice(dated[0].length);
  if (/^\d|原话|原表达|said on|\d{4}\s*(?:年|[-/.]\s*\d)/i.test(rest)) return value;
  return rest.replace(
    /明年\s*(1[0-2]|0?[1-9])\s*月/g,
    (_, month) => String(Number(dated[1]) + 1) + '年' + Number(month) + '月'
  );
}

function section(line: string) {
  const heading = /^(#{1,6})\s+/.exec(line);
  const title = line
    .slice(heading?.[0].length ?? 0)
    .replace(/[*_[\]【】]/g, '')
    .replace(/[:：]$/, '')
    .trim();
  if (!heading && !/^(推断|推测|明确|inference|inferred|explicit)$/i.test(title)) return;
  return {
    depth: heading?.[1].length ?? 0,
    inferred: uncertain.test(title),
    explicit: /^(明确|explicit)/i.test(title)
  };
}

export function previewImport(
  raw: string,
  allowed: readonly Scope[],
  saved: Pick<OwnerMemoryRecord, 'body'>[]
): Candidate[] {
  if (!raw.trim() || Buffer.byteLength(raw) > 8192) throw new TypeError();
  const lines = raw
    .split(/[\r\n]+/)
    .map((line) => line.trim())
    .filter((line) => line && !/^\[\/?MEMORY_IMPORT_V1\]$/.test(line));
  if (!lines.length || lines.length > 32) throw new TypeError();
  const candidates: Candidate[] = [];
  const seen = new Set(saved.map((r) => normal(r.body)));
  let inferenceDepth: number | undefined;
  for (const line of lines) {
    const header = section(line);
    if (header) {
      if (header.inferred) inferenceDepth = Math.min(inferenceDepth ?? header.depth, header.depth);
      else if (header.explicit || (inferenceDepth !== undefined && header.depth <= inferenceDepth))
        inferenceDepth = undefined;
      continue;
    }
    if (sensitive.test(line.normalize('NFKC')) || Buffer.byteLength(line) > 768) {
      candidates.push({ status: 'skip', reason: '可能包含私密资料、临时事项或指令，已过滤。' });
      continue;
    }
    const parts = line.split(/[。；;]|(?<=\.)\s+/);
    // A qualifier on the first clause may apply to later clauses in that same line.
    let inferred = inferenceDepth !== undefined;
    for (const part of parts) {
      let body = resolveDate(
        part
          .replace(/^[\s>*#•+-]+|^\d+[.)、]\s*/g, '')
          .replaceAll('**', '')
          .replace(/^(?:\[明确\]|【明确】|明确|explicit)\s*[:：]?\s*/i, '')
          .trim()
      ).trim();
      if (!body) continue;
      inferred ||= uncertain.test(body);
      if (inferred && !uncertain.test(body)) body = '推断：' + body;
      const category = topic(body);
      const outOfScope = topics.some(
        ([scope, match]) => !allowed.includes(scope) && match.test(body)
      );
      if (!category || outOfScope || seen.has(normal(body))) {
        candidates.push({
          status: 'skip',
          reason: seen.has(normal(body)) ? '已有相同内容。' : '不在本次范围。'
        });
        continue;
      }
      seen.add(normal(body));
      const related = saved.find((r) => topic(r.body) === category);
      const conflict = risk.test(body) && saved.find((r) => riskOverlap(body, r.body));
      if (
        relative.test(body) ||
        uncertain.test(body) ||
        conflict ||
        (/保守|稳健|激进|进取|aggressive|conservative/i.test(body) &&
          !scoped.test(body) &&
          !overall.test(body))
      ) {
        candidates.push({
          status: 'review',
          body,
          ...(conflict ? { existing: conflict.body } : {}),
          reason: relative.test(body)
            ? '原话时间不明或冲突，请写清具体年月。'
            : conflict && scoped.test(body)
              ? '两条限制适用于同一笔钱吗？请核对原记忆，再说明适用范围。'
              : risk.test(body)
                ? '适用于整个组合还是某一笔钱？请改写并重新预览。'
                : '请核实推断或旧说法，改写后重新预览。'
        });
      } else if (related) {
        candidates.push({
          status: 'supplement',
          body,
          existing: related.body,
          reason: '作为独立补充，保留原记忆。'
        });
      } else candidates.push({ status: 'add', body, reason: '等待你确认。' });
    }
  }
  if (!candidates.length || candidates.length > 32) throw new TypeError();
  // Consider both sides before offering checkboxes, independent of paste order.
  const risks = candidates.filter(
    (c): c is Candidate & { body: string } => !!c.body && risk.test(c.body)
  );
  for (const c of risks) {
    const local = scoped.test(c.body);
    if (!risks.some((other) => other !== c && scoped.test(other.body) === local)) continue;
    if (c.status !== 'review') {
      c.status = 'review';
      c.reason = local
        ? '本批有多条单笔风险限制，是否针对同一笔钱？请核对后重新预览。'
        : '本批有不同的风险说法，请核对范围后重新预览。';
    }
  }
  return candidates;
}
