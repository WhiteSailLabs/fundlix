type MemoryMethod = 'GET' | 'DELETE' | 'PATCH' | 'POST';
type Version = string | number;
type MemoryText = { body: string; enabled: boolean };
type MemoryRow = MemoryText & {
  id: string;
  version: Version;
  source?: { kind: string; ref: string };
};
type MemoryReadState = 'idle' | 'loading' | 'ready' | 'error';
type MemoryEditor = MemoryRow | (MemoryText & { id: null; version?: never });
type MemoryPayload =
  Record<string, unknown> | (MemoryText & { version?: Version }) | { version: Version };
type MemoryPageOptions = {
  root: HTMLElement;
  navigate: (open: boolean) => void;
  request?: typeof requestOwnerMemory;
};
type MemoryControls = {
  form: HTMLFormElement;
  body: HTMLTextAreaElement;
  enabled: HTMLInputElement;
  query: HTMLInputElement;
  list: HTMLUListElement;
} & Record<
  | 'add'
  | 'back'
  | 'refresh'
  | 'cancel'
  | 'save'
  | 'load-current'
  | 'keep'
  | 'use-current'
  | 'clear-query',
  HTMLButtonElement
> &
  Record<
    | 'status'
    | 'overview'
    | 'filter'
    | 'filter-status'
    | 'empty'
    | 'editor'
    | 'editor-title'
    | 'conflict'
    | 'compare'
    | 'current-body'
    | 'current-status',
    HTMLElement
  >;
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object';
}
function errorStatus(value: unknown): unknown {
  return isRecord(value) ? value.status : undefined;
}

const PATH = '/api/owner/memories';
const LIMIT = 8 * 1024;
const markup = `
<button type="button" data-memory="back" class="secondary workspace-page-back">返回工作台</button>
<header class="memory-page-header workspace-page-header">
  <div><h1 id="owner-memory-heading" tabindex="-1">记忆管理</h1>
    <p class="muted">查看和编辑已保存的记忆。停用后不参与检索，但仍可在这里查看和修改。</p></div>
</header>
<div class="memory-page-actions">
  <button type="button" data-memory="add">新增记忆</button>
  <button type="button" data-memory="refresh" class="secondary">刷新列表</button>
</div>
<p data-memory="status" role="status" class="muted memory-status"></p>
<p data-memory="overview" class="memory-overview" hidden></p>
<div data-memory="empty" class="memory-empty" hidden><h2>让 Fundlix 记住你的长期偏好</h2><p>例如：日报先写重要变化，或者投资研究优先查原文。点击上方“新增记忆”即可保存；你可以随时停用或修改。</p></div>
<button type="button" class="secondary" data-import="launch" hidden>发起记忆迁移</button>
<section data-import="panel" aria-label="记忆迁移" hidden>
  <fieldset data-import="controls">
    <legend>从其他助手带来长期偏好</legend>
    <fieldset data-import="setup">
      <legend>提取范围</legend>
      <label><input type="checkbox" value="investment" checked> 投资偏好</label>
      <label><input type="checkbox" value="communication" checked> 沟通方式</label>
      <label><input type="checkbox" value="career"> 职业与学习</label>
      <label><input type="checkbox" value="life"> 生活与家庭规划</label>
      <label>请求<textarea data-import="intent" rows="2" maxlength="160"></textarea></label>
      <button type="button" data-import="send">发送请求</button>
    </fieldset>
    <div data-import="prompt-card" hidden>
      <label>提取提示词<textarea data-import="prompt" rows="5" readonly></textarea></label>
      <button type="button" class="secondary" data-import="copy">复制提示词</button>
      <p>请先移除真实持仓、账号、联系方式和凭据。预览由当前工作台处理，勾选并确认后才保存。</p>
      <label>来源<select data-import="source"><option>其他助手</option><option>ChatGPT</option><option>Claude</option><option>Gemini</option></select></label>
      <label>外部回复<textarea data-import="paste" rows="5" maxlength="8192" autocomplete="off"></textarea></label>
      <button type="button" data-import="preview">预览记忆</button>
    </div>
    <p data-import="result" role="status"></p>
    <div data-import="cards"></div>
    <button type="button" data-import="save" hidden>确认保存所选记忆</button>
    <button type="button" class="secondary" data-import="close">取消迁移</button>
  </fieldset>
</section>
<div class="memory-page-actions" data-import="undo"></div>
<section data-memory="editor" aria-labelledby="memory-editor-title" hidden>
  <h2 id="memory-editor-title" data-memory="editor-title"></h2>
  <form data-memory="form">
    <label for="owner-memory-body">记忆内容</label>
    <textarea id="owner-memory-body" data-memory="body" rows="6" required maxlength="8192"></textarea>
    <label><input type="checkbox" data-memory="enabled"> 参与记忆检索</label>
    <div class="memory-page-actions">
      <button type="submit" data-memory="save">保存</button>
      <button type="button" data-memory="cancel" class="secondary">取消编辑</button>
    </div>
  </form>
  <section data-memory="conflict" aria-label="版本冲突" hidden>
    <p>这条记忆有更新或已被删除。你的草稿还在上方。</p>
    <button type="button" data-memory="load-current" class="secondary">读取最新版本</button>
    <div data-memory="compare" hidden>
      <p data-memory="current-status"></p>
      <pre data-memory="current-body"></pre>
      <button type="button" data-memory="keep" class="secondary">保留草稿，基于最新版本继续</button>
      <button type="button" data-memory="use-current" class="secondary">采用最新版本</button>
    </div>
  </section>
</section>
<div data-memory="filter" class="memory-filter" hidden>
  <label for="owner-memory-query">在本页记忆中查找</label>
  <div><input id="owner-memory-query" data-memory="query" type="text" inputmode="search" autocomplete="off" spellcheck="false" maxlength="160" placeholder="输入记忆中的关键词"><button type="button" data-memory="clear-query" class="secondary" hidden>清除筛选</button></div>
  <small data-memory="filter-status" role="status"></small>
</div>
<ul data-memory="list" class="memory-page-list" aria-label="记忆条目"></ul>`;

export async function requestOwnerMemory(
  method: MemoryMethod,
  path: string,
  payload?: MemoryPayload,
  transport: (path: string, options: RequestInit) => Promise<Response> = fetch
): Promise<unknown> {
  const response = await transport(path, {
    method,
    signal: AbortSignal.timeout(15000),
    cache: 'no-store',
    credentials: 'same-origin',
    ...(payload === undefined
      ? {}
      : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) })
  });
  if (!response.ok)
    throw Object.assign(Error('MEMORY_REQUEST_FAILED'), { status: response.status });
  if (response.status === 204) return null;
  return response.json();
}

// Only a successful authoritative read may render an empty state. A failed
// refresh preserves previously read rows, but labels them as stale.
export function memoryListPresentation(
  rows: readonly MemoryText[],
  readState: MemoryReadState,
  wasRead: boolean
) {
  const enabled = rows.filter((row) => row.enabled).length;
  const summary = `已启用 ${enabled} 条 · 已停用 ${rows.length - enabled} 条`;
  return {
    overview:
      readState === 'ready'
        ? summary
        : readState === 'error' && wasRead
          ? '上次读取：' + summary
          : '',
    empty: readState === 'ready' && rows.length === 0
  };
}

// This is a view of rows the owner already read, not a server-side recall.
export function memoryTextMatches(texts: readonly MemoryText[], query: string) {
  const normalize = (value: string) => value.normalize('NFKC').toLowerCase();
  const term = normalize(query.trim());
  return texts.map((row) => !term || normalize(row.body).includes(term));
}

export function mountOwnerMemory({
  root,
  navigate,
  request = requestOwnerMemory
}: MemoryPageOptions) {
  root.innerHTML = markup;
  const node = <K extends keyof MemoryControls>(key: K): MemoryControls[K] => {
    const element = root.querySelector<MemoryControls[K]>('[data-memory="' + key + '"]');
    if (!element) throw Error('MISSING_MEMORY_CONTROL: ' + key);
    return element;
  };
  const form = node('form'),
    body = node('body'),
    enabled = node('enabled'),
    query = node('query');
  let scope: string | null | undefined,
    epoch = 0,
    rows: MemoryRow[] = [],
    editor: MemoryEditor | null = null,
    current: MemoryRow | null = null,
    conflict = false,
    busy = false,
    visible = false,
    ready = false,
    readState: MemoryReadState = 'idle';
  const label = (value: boolean) => (value ? '已启用' : '已停用');
  const status = (text: string) => {
    node('status').textContent = text;
  };
  const address = (id: string) => PATH + '/' + encodeURIComponent(id);
  function valid(row: unknown, id?: string): row is MemoryRow {
    return (
      isRecord(row) &&
      typeof row.id === 'string' &&
      (id === undefined || row.id === id) &&
      typeof row.body === 'string' &&
      typeof row.enabled === 'boolean' &&
      (Number.isSafeInteger(row.version) || typeof row.version === 'string')
    );
  }
  const widget = <T extends HTMLElement>(name: string) =>
    root.querySelector<T>('[data-import="' + name + '"]')!;
  const launch = widget<HTMLButtonElement>('launch'),
    panel = widget('panel'),
    result = widget('result'),
    intent = widget<HTMLTextAreaElement>('intent'),
    paste = widget<HTMLTextAreaElement>('paste'),
    prompt = widget<HTMLTextAreaElement>('prompt'),
    cards = widget('cards'),
    save = widget<HTMLButtonElement>('save'),
    source = widget<HTMLSelectElement>('source'),
    promptCard = widget('prompt-card'),
    undoList = widget('undo'),
    setup = widget<HTMLFieldSetElement>('setup'),
    controls = widget<HTMLFieldSetElement>('controls');
  let ticket = '',
    batch = '',
    importAvailable = false;
  const clearCards = () => {
    batch = '';
    cards.replaceChildren();
    save.hidden = true;
  };
  function resetImport() {
    ticket = '';
    intent.value = paste.value = prompt.value = result.textContent = '';
    source.value = '其他助手';
    for (const box of setup.querySelectorAll<HTMLInputElement>('input'))
      box.checked = box.defaultChecked;
    setup.disabled = false;
    panel.hidden = promptCard.hidden = true;
    launch.hidden = !importAvailable;
    clearCards();
  }
  function renderBatches() {
    undoList.replaceChildren();
    if (!importAvailable) return;
    const groups = new Map<string, number>();
    for (const row of rows) {
      const ref = row.source?.kind === 'import' ? row.source.ref : '';
      const id = /^import:([a-f0-9-]{36}):\d+$/.exec(ref)?.[1];
      if (id) groups.set(id, (groups.get(id) ?? 0) + 1);
    }
    for (const [id, count] of groups) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'secondary';
      button.textContent = '撤销迁移 ' + id.slice(0, 8) + '（' + count + ' 条）';
      button.disabled = busy || !!editor;
      button.onclick = () => {
        if (!window.confirm('只撤销本批未被修改的记忆，保留后来改过的条目。')) return;
        transfer({ action: 'memory_import.undo', batch: id }, (data) => {
          if (!Array.isArray(data.removed) || !Array.isArray(data.conflicts)) throw Error();
          const removed = data.removed;
          rows = rows.filter((r) => !removed.includes(r.id));
          status(
            '已撤销 ' + data.removed.length + ' 条，保留有冲突的 ' + data.conflicts.length + ' 条。'
          );
          resetImport();
        });
      };
      undoList.append(button);
    }
  }
  function transfer(
    payload: Record<string, unknown>,
    apply: (data: Record<string, unknown>) => void
  ) {
    if (!importAvailable || editor || !ready || busy) return;
    void perform(async (active) => {
      try {
        const data = await request('POST', PATH + '/import', payload);
        if (!active() || !visible) return;
        if (!isRecord(data)) throw Error();
        apply(data);
      } catch (error) {
        if (active()) {
          const prefix =
            typeof payload.batch === 'string' ? '批次 ' + payload.batch.slice(0, 8) + ' · ' : '';
          const message = prefix + '未收到有效回执。请刷新列表核对，过期的预览需要重新生成。';
          result.textContent = message;
          failure(error, message);
        }
      }
    });
  }
  launch.onclick = () => {
    resetImport();
    panel.hidden = false;
    launch.hidden = true;
    intent.value = '帮我生成一段可复制的记忆提取提示词';
    intent.focus();
  };
  widget('close').onclick = () => {
    resetImport();
    launch.focus();
  };
  widget('send').onclick = () => {
    const scopes = Array.from(
      setup.querySelectorAll<HTMLInputElement>('input:checked'),
      (el) => el.value
    );
    if (!scopes.length || !intent.value.trim()) {
      result.textContent = '请填写请求并选择范围。';
      return;
    }
    transfer(
      { action: 'memory_import.generate_prompt', intent: intent.value.trim(), scopes },
      (data) => {
        if (typeof data.ticket !== 'string' || typeof data.prompt !== 'string') throw Error();
        ticket = data.ticket;
        prompt.value = data.prompt;
        setup.disabled = true;
        promptCard.hidden = false;
        result.textContent = '提取提示词已生成。请自行在其他助手中使用，再把回复贴回这里。';
      }
    );
  };
  widget('copy').onclick = async () => {
    const revision = epoch;
    prompt.select();
    try {
      await navigator.clipboard.writeText(prompt.value);
      if (epoch === revision && ticket) result.textContent = '已复制提示词。';
    } catch {
      if (epoch === revision && ticket) result.textContent = '请手动复制已选中的提示词。';
    }
  };
  paste.oninput = source.onchange = () => {
    clearCards();
    result.textContent = '请预览修改后的内容。';
  };
  widget('preview').onclick = () => {
    clearCards();
    // Drop obvious secrets in the browser before sending anything to the owner host.
    const cleaned = paste.value
      .split(/[\r\n]+/)
      .map((line) =>
        /[\p{Cc}\p{Cf}@<>]|https?:|\d{6}|(?:\d[ -]?){10}|[A-Za-z0-9_-]{28}|账户|账号|银行卡|身份证|证件|护照|验证码|助记词|私钥|密钥|密码|口令|地址|住址|邮箱|电话|微信|手机|联系|余额|持仓|持有|交易明细|api.?key|secret|password|passcode|token|bearer|passport|account|holdings?|balance|credential|phone|address|email|credit card|seed phrase|ssn|private.?key/iu.test(
          line.normalize('NFKC')
        )
          ? '敏感资料已过滤'
          : line
      )
      .join('\n');
    if (new TextEncoder().encode(cleaned).length > LIMIT) {
      result.textContent = '回复超过 8 KiB，请分批预览。';
      return;
    }
    if (!cleaned.trim()) {
      result.textContent = '请先贴入回复。';
      return;
    }
    paste.value = cleaned;
    transfer(
      { action: 'memory_import.preview', ticket, paste: cleaned, assistant: source.value },
      (data) => {
        if (!Array.isArray(data.cards) || typeof data.batch !== 'string') throw Error();
        batch = data.batch;
        const labels = { add: '可新增', supplement: '可补充', review: '需要确认', skip: '已跳过' };
        const editable: HTMLTextAreaElement[] = [];
        for (const [index, card] of data.cards.entries()) {
          const field = document.createElement('fieldset'),
            heading = document.createElement('legend');
          heading.textContent = labels[card.status as keyof typeof labels];
          field.append(heading);
          if (card.existing) {
            const prior = document.createElement('p');
            prior.textContent = '已有记忆：' + card.existing;
            field.append(prior);
          }
          if (card.body) {
            const input = document.createElement('textarea');
            input.value = card.body;
            input.setAttribute('aria-label', '候选 ' + (index + 1));
            editable.push(input);
            input.oninput = () => {
              batch = '';
              save.hidden = true;
              paste.value = editable.map((e) => e.value).join('\n');
              result.textContent = '候选已改写，请重新预览后再勾选。';
            };
            field.append(input);
          }
          const reason = document.createElement('p');
          reason.textContent = card.reason;
          field.append(reason);
          if (card.status === 'add' || card.status === 'supplement') {
            const select = document.createElement('input'),
              label = document.createElement('label');
            select.type = 'checkbox';
            select.checked = true;
            select.value = String(index);
            label.append(select, ' 保存这条');
            field.append(label);
          }
          cards.append(field);
        }
        paste.value = editable.map((e) => e.value).join('\n');
        save.hidden = !cards.querySelector('input');
        result.textContent =
          '已生成 ' + data.cards.length + ' 项，尚未保存。推断和冲突请先改写再预览。';
      }
    );
  };
  save.onclick = () => {
    const selected = Array.from(cards.querySelectorAll<HTMLInputElement>('input:checked'), (el) =>
      Number(el.value)
    );
    if (!selected.length || !batch) {
      result.textContent = '未选择可保存的条目。';
      return;
    }
    save.hidden = true;
    transfer({ action: 'memory_import.confirm', batch, selected }, (data) => {
      if (data.batch !== batch) throw Error();
      if (data.replay === true) {
        result.textContent = '本批已受理，请刷新列表核对。';
        return;
      }
      if (!Array.isArray(data.items) || data.items.length !== cards.childElementCount)
        throw Error();
      const counts = { saved: 0, review: 0, unsaved: 0, skipped: 0 };
      const learned: string[] = [],
        errors: string[] = [];
      const confirmed: MemoryRow[] = [];
      for (const [index, item] of data.items.entries()) {
        if (item.index !== index || !Object.hasOwn(counts, item.status)) throw Error();
        if (selected.includes(index) !== (item.status === 'saved' || item.status === 'unsaved'))
          throw Error();
        counts[item.status as keyof typeof counts]++;
        if (item.status === 'saved') {
          const row = {
            ...item,
            enabled: true,
            source: { kind: 'import', ref: 'import:' + batch + ':' + item.index }
          };
          if (
            !valid(row) ||
            row.version !== 1 ||
            row.body !== cards.children[index].querySelector('textarea')?.value
          )
            throw Error();
          confirmed.push(row);
          learned.push(row.body);
        } else if (item.status === 'unsaved')
          errors.push('第 ' + (item.index + 1) + ' 条：' + item.reason);
      }
      for (const row of confirmed) update(row);
      const short = batch.slice(0, 8);
      resetImport();
      status(
        '批次 ' +
          short +
          ' · 已保存 ' +
          counts.saved +
          ' 条，仍需确认 ' +
          counts.review +
          ' 条，未保存 ' +
          counts.unsaved +
          ' 条，已跳过 ' +
          counts.skipped +
          ' 条。' +
          errors.join(' ') +
          (learned.length ? ' 本次记住了：' + learned.join('；') : '')
      );
    });
  };
  function applyFilter() {
    const box = node('filter'),
      info = node('filter-status'),
      clear = node('clear-query');
    box.hidden = !ready || (rows.length < 2 && !query.value);
    query.disabled = clear.disabled = busy || Boolean(editor);
    clear.hidden = !query.value;
    const results = memoryTextMatches(rows, query.value);
    for (const [i, item] of Array.from(node('list').children).entries())
      (item as HTMLElement).hidden = results[i] === false;
    const count = results.filter(Boolean).length;
    info.textContent =
      !box.hidden && query.value.trim()
        ? count
          ? '本页匹配 ' + count + ' / ' + rows.length + ' 条记忆。'
          : '本页没有匹配的记忆。可以换个关键词，或清除筛选。'
        : '';
  }
  function clearFilter() {
    query.value = '';
    applyFilter();
    if (node('filter').hidden) node('add').focus();
    else query.focus();
  }
  query.addEventListener('input', applyFilter);
  query.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || event.isComposing || !query.value) return;
    event.preventDefault();
    clearFilter();
  });
  node('clear-query').addEventListener('click', clearFilter);
  function unavailable() {
    query.value = '';
    importAvailable = false;
    resetImport();
    status('暂时无法访问记忆管理，请返回并重新登录。');
    rows = [];
    editor = null;
    current = null;
    conflict = false;
    ready = false;
    readState = 'idle';
    scope = null;
    busy = false;
    epoch++;
    body.value = '';
    enabled.checked = false;
    node('current-body').textContent = '';
    render();
  }
  function failure(error: unknown, text: string) {
    if (
      errorStatus(error) === 401 ||
      errorStatus(error) === 403 ||
      errorStatus(error) === 412 ||
      (importAvailable && errorStatus(error) === 404)
    ) {
      unavailable();
      return;
    }
    status(text);
  }
  async function perform(work: (active: () => boolean) => Promise<void>) {
    if (!scope || busy) return;
    const revision = epoch;
    const active = () => revision === epoch;
    busy = true;
    render(false);
    try {
      await work(active);
    } finally {
      if (active()) {
        busy = false;
        render();
      }
    }
  }
  function render(redraw = true) {
    root.setAttribute('aria-busy', String(busy));
    launch.hidden = !importAvailable || !panel.hidden;
    launch.disabled = controls.disabled = busy || !scope || !!editor;
    renderBatches();
    node('refresh').disabled = busy || !scope;
    node('add').disabled = busy || !ready || Boolean(editor);
    node('editor').hidden = !editor;
    node('editor-title').textContent = editor?.id ? '编辑记忆' : '新增记忆';
    body.readOnly = busy;
    enabled.disabled = busy;
    node('cancel').disabled = busy;
    node('save').disabled = busy || conflict;
    node('conflict').hidden = !conflict;
    node('load-current').disabled = busy;
    node('keep').disabled = busy;
    node('use-current').disabled = busy;
    node('compare').hidden = !current;
    node('current-body').textContent = current?.body ?? '';
    node('current-status').textContent = current ? '最新版本 · ' + label(current.enabled) : '';
    const list = node('list');
    const presentation = memoryListPresentation(rows, readState, ready);
    node('overview').textContent = presentation.overview;
    node('overview').hidden = !presentation.overview;
    node('empty').hidden = !presentation.empty || Boolean(editor);
    if (!redraw) {
      applyFilter();
      for (const button of list.querySelectorAll('button'))
        button.disabled = busy || Boolean(editor);
      return;
    }
    const make = <K extends keyof HTMLElementTagNameMap>(tag: K, text: string, cls?: string) => {
      const result = document.createElement(tag);
      result.textContent = text;
      if (cls) result.className = cls;
      return result;
    };
    list.replaceChildren(
      ...rows.map((row) => {
        const item = make('li', ''),
          actions = make('div', '', 'memory-page-actions');
        const edit = make('button', '编辑', 'secondary'),
          remove = make('button', '删除', 'secondary');
        for (const button of [edit, remove]) {
          button.type = 'button';
          button.disabled = busy || Boolean(editor);
        }
        edit.dataset.memoryAction = 'edit';
        edit.addEventListener('click', () => void editEntry(row.id));
        remove.addEventListener('click', () => void deleteEntry(row));
        actions.append(edit, remove);
        const badge = make('p', label(row.enabled), 'memory-badge');
        badge.setAttribute('data-enabled', String(row.enabled));
        item.append(badge, make('p', row.body, 'memory-copy'), actions);
        return item;
      })
    );
    applyFilter();
  }
  function update(row: MemoryRow) {
    const index = rows.findIndex((entry) => entry.id === row.id);
    if (index < 0) rows = [row, ...rows];
    else rows = rows.map((entry) => (entry.id === row.id ? row : entry));
  }
  function setEditor(row: MemoryRow | null, focus = true) {
    editor = row ?? { id: null, enabled: true, body: '' };
    current = null;
    conflict = false;
    body.value = editor.body;
    enabled.checked = editor.enabled;
    render(false);
    if (focus) body.focus();
  }
  function clearEditor() {
    editor = null;
    current = null;
    conflict = false;
    body.value = '';
    enabled.checked = false;
    render();
  }
  // The list is rebuilt after a write; its original Edit button is detached.
  // Resolve the logical row in the new tree (or Add if it no longer exists).
  function focusEditorTrigger(id: string | null) {
    const index = id === null ? -1 : rows.findIndex((row) => row.id === id);
    const item = index < 0 ? null : (node('list').children.item(index) as HTMLElement | null);
    const edit =
      item && !item.hidden
        ? item.querySelector<HTMLButtonElement>('[data-memory-action="edit"]')
        : null;
    (edit ?? (id !== null && query.value && !node('filter').hidden ? query : node('add'))).focus();
  }
  function acceptMemoryList(data: unknown) {
    if (
      !isRecord(data) ||
      !Array.isArray(data.memories) ||
      !data.memories.every((row: unknown) => valid(row))
    )
      throw Error('INVALID_MEMORY_LIST');
    rows = data.memories;
    importAvailable = data.memoryImport === true;
    if (!importAvailable) resetImport();
    ready = true;
    readState = 'ready';
  }
  function refresh() {
    return perform(async (active) => {
      readState = 'loading';
      status('正在读取记忆…');
      render(false);
      try {
        const data = await request('GET', PATH);
        if (!active()) return;
        acceptMemoryList(data);
        status(rows.length ? `共 ${rows.length} 条记忆。` : '还没有保存的记忆。');
      } catch (error) {
        if (active()) {
          readState = 'error';
          failure(error, '暂时读不到记忆列表，请重试。');
        }
      }
    });
  }
  function editEntry(id: string) {
    return perform(async (active) => {
      try {
        const row = await request('GET', address(id));
        if (!active()) return;
        if (!valid(row, id)) throw Error('INVALID_MEMORY');
        update(row);
        setEditor(row);
        status('');
      } catch (error) {
        if (active()) failure(error, '未能打开该条记忆，请刷新列表。');
      }
    });
  }
  function deleteEntry(row: MemoryRow) {
    if (!scope || busy || editor || !window.confirm('确定删除这条记忆？删除后将不再参与检索。'))
      return;
    return perform(async (active) => {
      try {
        await request('DELETE', address(row.id), { version: row.version });
        if (!active()) return;
        rows = rows.filter((entry) => entry.id !== row.id);
        status('已删除记忆。' + (rows.length ? '' : '还没有保存的记忆。'));
      } catch (error) {
        if (active())
          failure(
            error,
            errorStatus(error) === 409
              ? '这条记忆已变化或已删除。请先刷新列表，再决定是否删除。'
              : '未确认删除，请先刷新列表核对。'
          );
      }
    });
  }
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (!editor || conflict || busy || !scope) return;
    const text = body.value.trim(),
      activeFlag = enabled.checked;
    if (!text || new TextEncoder().encode(text).length > LIMIT) {
      status(text ? '记忆正文不能超过 8 KiB。' : '请输入记忆内容。');
      return;
    }
    const { id, version } = editor;
    if (id && text === editor.body && activeFlag === editor.enabled) {
      status('没有需要保存的更改。');
      return;
    }
    const revision = epoch;
    let returnFocus = false;
    void perform(async (active) => {
      try {
        const row = await request(id ? 'PATCH' : 'POST', id ? address(id) : PATH, {
          ...(id ? { version } : {}),
          body: text,
          enabled: activeFlag
        });
        if (!active()) return;
        if (!valid(row, id || undefined)) throw Error('INVALID_MEMORY');
        update(row);
        const focused = root.ownerDocument.activeElement;
        returnFocus = focused === root.ownerDocument.body || node('editor').contains(focused);
        clearEditor();
        status(id ? '已更新记忆。' : '已新增记忆。');
      } catch (error) {
        if (!active()) return;
        if (id && errorStatus(error) === 409) {
          conflict = true;
          current = null;
          status('未保存：版本已变化。');
        } else failure(error, '未确认保存。草稿已保留，请先刷新列表核对。');
      }
    }).then(() => {
      // perform() reenables controls only after processing the receipt. Never
      // focus a hidden page or a different owner after a late response.
      if (returnFocus && visible && revision === epoch) focusEditorTrigger(id);
    });
  });
  node('load-current').addEventListener('click', () => {
    if (!conflict || !editor?.id) return;
    const id = editor.id;
    void perform(async (active) => {
      try {
        const row = await request('GET', address(id));
        if (!active()) return;
        if (!valid(row, id)) throw Error('INVALID_MEMORY');
        current = row;
        update(row);
        status('可以保留草稿并继续编辑，或采用最新版本。');
      } catch (error) {
        if (!active()) return;
        if (errorStatus(error) !== 404) {
          failure(error, '暂时读不到最新版本。');
          return;
        }
        // An item 404 can also conceal an expired owner session. Confirm
        // collection access before treating the missing row as a deletion.
        current = null;
        try {
          const data = await request('GET', PATH);
          if (!active()) return;
          acceptMemoryList(data);
          if (rows.some((entry) => entry.id === id)) {
            status('列表中仍有这条记忆，请重试读取最新版本。');
            return;
          }
          status('当前列表已找不到原记忆。请复制当前草稿，取消编辑后可新增一条。');
          if (visible) body.focus();
        } catch (recheckError) {
          if (!active()) return;
          if (errorStatus(recheckError) === 404) unavailable();
          else failure(recheckError, '暂时无法确认原记忆是否已删除。草稿已保留，请重试。');
        }
      }
    });
  });
  node('keep').addEventListener('click', () => {
    if (!current || busy) return;
    editor = current;
    current = null;
    conflict = false;
    render();
    status('保留了当前草稿。确认后再保存。');
    body.focus();
  });
  node('use-current').addEventListener('click', () => {
    if (!current || busy) return;
    setEditor(current);
    status('草稿已替换为最新版本。');
  });
  node('cancel').addEventListener('click', () => {
    if (!busy && editor) {
      const { id } = editor;
      clearEditor();
      status('已取消编辑。');
      focusEditorTrigger(id);
    }
  });
  node('add').addEventListener('click', () => {
    if (ready && !busy && !editor) {
      setEditor(null);
      status('');
    }
  });
  node('refresh').addEventListener('click', () => void refresh());
  node('back').addEventListener('click', () => {
    hide();
    document.getElementById('owner-memory-link')?.focus();
  });
  function hide() {
    if (!visible) return;
    query.value = '';
    applyFilter();
    resetImport();
    visible = false;
    root.hidden = true;
    navigate(false);
  }
  return {
    setScope(next: string | null) {
      if (next === scope) return;
      query.value = '';
      importAvailable = false;
      resetImport();
      scope = next;
      epoch++;
      rows = [];
      busy = false;
      ready = false;
      readState = 'idle';
      clearEditor();
      status('');
      if (!scope && visible) hide();
    },
    show() {
      if (!scope) return false;
      visible = true;
      root.hidden = false;
      navigate(true);
      root.querySelector('h1')?.focus();
      if (!editor) void refresh();
      return true;
    },
    hide
  };
}
