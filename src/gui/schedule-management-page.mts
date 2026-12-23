const kindNames = {
  once: '单次任务',
  'daily-watch': '每日追踪',
  'daily-digest': '邮件摘要'
};
const stateNames = {
  confirmed: '待执行',
  missed: '已错过',
  enabled: '已启用',
  running: '执行中',
  submitted: '已提交',
  paused: '已暂停',
  completed: '已完成',
  failed: '未完成',
  cancelled: '已取消',
  'needs-review': '需要确认',
  'autorun-off': '未开启自动执行',
  'delivery-unavailable': '暂不能发送'
};

type ScheduleItem = {
  id: string;
  kind: keyof typeof kindNames;
  state: string;
  title?: string;
  localTime?: string;
  scheduledAt?: string;
  timeZone?: string;
  latest?: { date: string; state: string } | null;
  capabilities?: { edit?: boolean; cancel?: boolean };
};
type ScheduleView = {
  schemaVersion: 'schedule-management-view@1';
  items: ScheduleItem[];
  detailsUnavailable?: boolean;
};
type WatchDetails = {
  items?: { id: string; question: string }[];
  digest?: { available?: boolean };
};
type ScheduleReadOptions = {
  readMain: () => Promise<ScheduleView>;
  readDetails?: (() => Promise<WatchDetails | null>) | null;
  isCurrent?: () => boolean;
};
type ManagementOptions = {
  root: HTMLElement;
  read: () => Promise<ScheduleView | null>;
  openEditor: (action: { mode: 'create' } | { mode: 'edit'; item: ScheduleItem }) => void;
  cancelOnce?: (id: string) => Promise<void>;
  mayCreate?: () => boolean;
  back: () => void;
};
function stateLabel(state: string): string {
  return Object.hasOwn(stateNames, state)
    ? stateNames[state as keyof typeof stateNames]
    : '等待更新';
}
// Keep the authoritative text visible; color is a secondary scanning cue.
// Recurring task configuration and its most recent execution are independent.
function stateTone(state: string) {
  if (['enabled', 'completed'].includes(state)) return 'positive';
  if (['confirmed', 'running', 'submitted'].includes(state)) return 'progress';
  if (['needs-review', 'autorun-off', 'delivery-unavailable'].includes(state)) return 'attention';
  if (['missed', 'failed'].includes(state)) return 'error';
  return 'neutral';
}

// These are transport receipts, not evidence that an inbox received a message.
const digestReceipts = {
  pending: ['邮件待处理', 'progress'],
  accepted: ['邮件服务已接收，尚未核实送达', 'progress'],
  'not-dispatched': ['邮件未发出', 'error'],
  unknown: ['发送结果未知，不会自动重发', 'attention'],
  unavailable: ['无可发送的正文', 'attention'],
  empty: ['没有纳入摘要的追踪', 'neutral']
} as const;

function latestExecution(item: ScheduleItem) {
  if (!item.latest) return { lastRun: '还没有执行记录', lastRunTone: 'neutral' };
  const { date, state } = item.latest;
  const [label, lastRunTone] =
    item.kind === 'daily-digest' && Object.hasOwn(digestReceipts, state)
      ? digestReceipts[state as keyof typeof digestReceipts]
      : [stateLabel(state), stateTone(state)];
  return { lastRun: [date, label].filter(Boolean).join(' · '), lastRunTone };
}

function scheduleTime(item: ScheduleItem) {
  const zone = item.timeZone;
  const zoneLabel = zone === 'Asia/Shanghai' ? '北京时间' : zone;
  let value = item.localTime ?? item.scheduledAt;
  // Native one-off tasks expose an absolute ISO instant; account-backed
  // one-offs and recurring tasks already carry a wall time. Never reinterpret
  // an unqualified wall time using the browser's own timezone.
  if (
    !item.localTime &&
    value &&
    zone &&
    /^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/u.test(value)
  ) {
    try {
      value = new Intl.DateTimeFormat('sv-SE', {
        timeZone: zone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hourCycle: 'h23'
      }).format(new Date(value));
    } catch {
      // An unknown zone or invalid date must not suggest a conversion succeeded.
      return value;
    }
  }
  return [value, zoneLabel].filter(Boolean).join(' · ');
}

export function scheduleRows(view: ScheduleView | null) {
  if (view?.schemaVersion !== 'schedule-management-view@1' || !Array.isArray(view.items)) {
    throw new TypeError('无法读取定时任务');
  }
  return view.items.map((item) => {
    if (!item || !Object.hasOwn(kindNames, item.kind) || typeof item.id !== 'string') {
      throw new TypeError('无法读取定时任务');
    }
    return {
      ...item,
      title:
        typeof item.title === 'string' && item.title.trim() ? item.title : kindNames[item.kind],
      stateLabel: stateLabel(item.state),
      stateTone: stateTone(item.state),
      when: scheduleTime(item),
      ...latestExecution(item)
    };
  });
}

// Mounts into the workspace's main region, not into a dialog. The host keeps
// ownership and mutation authority; callbacks connect to the existing editor.
export function mountScheduleManagementPage({
  root,
  read,
  openEditor,
  back,
  cancelOnce,
  mayCreate = () => true
}: ManagementOptions) {
  const doc = root.ownerDocument;
  const make = <K extends keyof HTMLElementTagNameMap>(
    tag: K,
    value?: string,
    className?: string
  ) => {
    const node = doc.createElement(tag);
    if (value) node.textContent = value;
    if (className) node.className = className;
    return node;
  };
  const button = (label: string, onClick: () => void) => {
    const node = make('button', label, 'secondary');
    node.type = 'button';
    node.addEventListener('click', onClick);
    return node;
  };
  const heading = make('h1', '定时任务');
  heading.tabIndex = -1;
  const header = make('header', '', 'schedule-management-header workspace-page-header');
  const title = make('div');
  title.append(heading, make('p', '管理定时研究和邮件摘要，查看最近一次执行。', 'muted'));
  const create = button('新建定时任务', () => openEditor({ mode: 'create' }));
  create.className = 'workspace-page-primary';
  header.append(title, create);
  const status = make('p', '', 'muted');
  status.setAttribute('role', 'status');
  const retry = button('重新加载', () => void refresh());
  retry.hidden = true;
  const rows = make('div', '', 'schedule-management-list');
  rows.setAttribute('aria-label', '任务列表');
  let alertsOnly = false;
  const attention = button('只看有提醒的任务', () => {
    alertsOnly = !alertsOnly;
    showAlerts();
  });
  attention.className += ' schedule-alert-filter';
  attention.hidden = true;
  function showAlerts() {
    attention.setAttribute('aria-pressed', String(alertsOnly));
    for (const row of rows.querySelectorAll<HTMLElement>('.schedule-management-row'))
      row.hidden = alertsOnly && row.dataset.alert !== 'true';
  }
  const empty = make('section', '', 'schedule-management-empty');
  empty.hidden = true;
  empty.append(
    make('h2', '让 Fundlix 帮你持续研究'),
    make('p', '例如每天 09:00 整理黄金与纳指要闻，或每天 18:00 追踪基金重要公告。'),
    make(
      'p',
      '点击上方“新建定时任务”设置问题和时间。新建不代表已经执行，实际执行结果可在任务列表中查看。'
    )
  );
  root.classList.add('schedule-management-page');
  const returnButton = button('返回工作台', back);
  returnButton.className += ' workspace-page-back';
  root.replaceChildren(returnButton, header, status, retry, attention, rows, empty);
  let revision = 0;
  async function refresh() {
    const latest = ++revision;
    create.hidden = !mayCreate();
    status.textContent = '正在加载定时任务…';
    retry.hidden = true;
    empty.hidden = true;
    rows.setAttribute('aria-busy', 'true');
    try {
      const view = await read();
      if (latest !== revision) return;
      const list = scheduleRows(view);
      rows.replaceChildren();
      status.textContent = list.length ? `共 ${list.length} 项任务` : '还没有定时任务。';
      empty.hidden = list.length !== 0 || !mayCreate();
      if (view?.detailsUnavailable) status.textContent += ' 暂时无法读取追踪详情。';
      let count = 0;
      for (const item of list) {
        const row = make('article', '', 'schedule-management-row');
        // Filter only already-displayed warning states. A pending delivery or
        // an intentional pause is not a failure, and this never retries a task.
        if (
          [item.stateTone, item.lastRunTone].some(
            (tone) => tone === 'error' || tone === 'attention'
          )
        ) {
          row.dataset.alert = 'true';
          count++;
        }
        const detail = make('div');
        const lastRun = make(
          'p',
          '最近执行：' + item.lastRun,
          'muted schedule-management-execution'
        );
        lastRun.dataset.tone = item.lastRunTone;
        detail.append(
          make('h2', item.title),
          make('p', [item.when, kindNames[item.kind]].filter(Boolean).join(' · '), 'muted'),
          lastRun
        );
        const actions = make('div', '', 'schedule-management-row-actions');
        const badge = make('span', item.stateLabel, 'schedule-management-state');
        badge.dataset.tone = item.stateTone;
        actions.append(badge);
        if (item.capabilities?.edit === true) {
          actions.append(button('编辑', () => openEditor({ mode: 'edit', item })));
        }
        if (
          item.kind === 'once' &&
          item.capabilities?.cancel &&
          cancelOnce &&
          /^w[0-9a-f]{24}$/.test(item.id)
        ) {
          const cancel = button('取消任务', async () => {
            if (!window.confirm('取消这次定时任务？')) return;
            cancel.disabled = true;
            try {
              await cancelOnce(item.id);
              if (latest === revision) await refresh();
            } catch {
              if (latest === revision) {
                status.textContent = '未确认取消，请重新加载任务。';
                retry.hidden = false;
              }
            }
          });
          actions.append(cancel);
        }
        row.append(detail, actions);
        rows.append(row);
      }
      if (count) status.textContent += ` · ${count} 项有提醒`;
      attention.hidden = count === 0 || count === list.length;
      if (attention.hidden) alertsOnly = false;
      showAlerts();
    } catch {
      if (latest !== revision) return;
      status.textContent = rows.childElementCount
        ? '暂时读不到最新状态。下方是上次读到的任务。'
        : '暂时读不到定时任务。请稍后重试。';
      retry.hidden = false;
    } finally {
      if (latest === revision) rows.setAttribute('aria-busy', 'false');
    }
  }
  return {
    refresh,
    focus: () => heading.focus(),
    close: () => {
      revision++;
      rows.replaceChildren();
      attention.hidden = true;
      alertsOnly = false;
      status.textContent = '';
      retry.hidden = true;
      empty.hidden = true;
    }
  };
}

// The management list and optional Watch labels share a database role.
// Fetch labels only after the management request has released its connection.
export async function readScheduleManagement({
  readMain,
  readDetails,
  isCurrent = () => true
}: ScheduleReadOptions): Promise<{ data: ScheduleView; digestAvailable: boolean }> {
  const data = await readMain();
  if (!readDetails || !isCurrent()) return { data, digestAvailable: false };
  try {
    const watch = await readDetails();
    const labels = new Map((watch?.items ?? []).map((item) => [item.id, item.question]));
    return {
      data: {
        ...data,
        items: data.items.map((item) =>
          (item.kind === 'daily-watch' || item.kind === 'once') && labels.has(item.id)
            ? { ...item, title: labels.get(item.id) }
            : item
        )
      },
      digestAvailable: watch?.digest?.available === true
    };
  } catch {
    return {
      data: { ...data, detailsUnavailable: true },
      digestAvailable: false
    };
  }
}

// Interpret only an explicit creation request. The normal editor shows the
// resolved date and time before the user saves. Never send a draft to a model.
export function scheduleFromChat(text: string, now = Date.now()) {
  const command =
    /^(?:请)?(?:帮我)?(?:创建|设置|新建|添加)(?:一个)?定时任务[：:，,\s]*(今天|明天|每天|每日)?\s*(上午|下午|晚上|早上|中午)?\s*/u.exec(
      text.trim()
    );
  if (!command) return;
  const [, day, period] = command;
  const clock =
    /^(\d{1,2})(?:(?:[:：]([0-5]\d)\s*(am|pm)?)|(?:点|时)(?:([0-5]?\d)分|(半))?|\s*(am|pm))/iu.exec(
      text.trim().slice(command[0].length)
    );
  if (!clock) return;
  const [, h, minutes, suffix, cnMinutes, half, meridiem] = clock;
  const ampm = suffix || meridiem;
  let hour = Number(h);
  if (hour > 23 || ((period || ampm) && (hour < 1 || hour > 12)) || (period && ampm)) return;
  const rest = text.trim().slice(command[0].length + clock[0].length);
  if (/^[:：]|^\d+分/.test(rest)) return;
  const question = rest.replace(/^[，,\s]*(?:提醒我|告诉我)?[：:，,\s]*/u, '').trim();
  if (!question || question.length > 3000 || /[\r\n]/.test(question)) return;
  if (period || ampm) hour = (hour % 12) + (/^(下午|晚上|中午|pm)$/i.test(period || ampm) ? 12 : 0);
  const localTime =
    String(hour).padStart(2, '0') +
    ':' +
    (minutes ?? cnMinutes ?? (half ? '30' : '00')).padStart(2, '0');
  if (day === '每天' || day === '每日') return { question, localTime };
  const date = (ms: number) => new Date(ms + 8 * 3600000).toISOString().slice(0, 10);
  const today = date(now);
  const past = Date.parse(today + 'T' + localTime + ':00+08:00') <= now;
  return {
    question,
    localTime,
    onceOn: day === '明天' || (!day && past) ? date(now + 86400000) : today
  };
}
