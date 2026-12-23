import { publicPdfNavigationQuery } from './public-pdf-navigation.mts';
export type InlineCitation = [HTMLSpanElement, string, number];
type SourcesEntry = {
  project: string | undefined;
  conversation: string | null;
  selection: number;
  messageId: string;
  open: boolean;
  content?: HTMLElement;
  value?: ReadSourceReply;
  loading?: boolean;
  inline?: InlineCitation[];
};
type ReadSourceReply = {
  messageId?: string;
  conversationId?: string;
  projectId?: string;
  availability: string;
  publicData?: { source: string; requestedOn: string; value: string | null; status: string };
  readSources?: {
    kind: string;
    id: string;
    cited: boolean;
    citationRef?: string;
    text: string;
    url: string;
    page: number;
    pages: number;
    cell?: { caption?: string; rowLabel: string; header: string; unit: string };
  }[];
};
function originalWebLink(href: string, pdf = false) {
  if (typeof href !== 'string') return null;
  try {
    const url = new URL(href);
    return url.protocol === 'https:' &&
      !url.username &&
      !url.password &&
      !href.includes('#') &&
      (!href.includes('?') || (pdf && publicPdfNavigationQuery(url)))
      ? url
      : null;
  } catch {
    return null;
  }
}
type Make = <K extends keyof HTMLElementTagNameMap>(
  tag: K,
  text?: string,
  cls?: string
) => HTMLElementTagNameMap[K];
type Scope = Pick<SourcesEntry, 'project' | 'conversation' | 'selection'> & { linkedPdf: boolean };

// Each workbench owns its disclosures. Reset invalidates pending reads without
// ever routing their results to the next conversation or account.
export function createAnswerSources({
  make,
  scope,
  read
}: {
  make: Make;
  scope: () => Scope;
  read: (path: string) => Promise<ReadSourceReply>;
}) {
  const entries = new Map<string, SourcesEntry>();
  function readSourcesContent(target: HTMLElement, value?: ReadSourceReply) {
    target.replaceChildren();
    if (!value) {
      target.append(make('p', '正在读取这条回答已保存的网页记录。', 'muted'));
      return;
    }
    const note = (
      {
        none: '没有查到本次已读取的网页原文。搜索预览不算原文。',
        partial: '仅显示仍可核对的网页摘录，记录不完整。',
        unavailable: '暂时无法核对已读取的网页摘录。'
      } as Record<string, string>
    )[value.availability];
    if (note) target.append(make('p', note, 'muted'));
    const publicData = value.publicData;
    if (publicData && /^\d{4}-\d{2}-\d{2}$/.test(publicData.requestedOn)) {
      const date = publicData.requestedOn;
      const official =
        'https://markets.newyorkfed.org/api/rates/secured/sofr/search.json?startDate=' +
        date +
        '&endDate=' +
        date;
      if (publicData.source === official) {
        const link = make('a', '纽约联储 · SOFR 原始数据');
        link.href = official;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        target.append(link);
        const available =
          publicData.status === 'available' &&
          typeof publicData.value === 'string' &&
          /^-?\d+(?:\.\d+)?$/.test(publicData.value);
        target.append(
          make('p', date + (available ? '：' + publicData.value + '%' : '：未读到可用观测值。'))
        );
      }
    }
    for (const source of Array.isArray(value.readSources) ? value.readSources : []) {
      const pdf =
        source?.kind === 'web-pdf-original-page' || source?.kind === 'web-pdf-original-cell@1';
      if (
        (!pdf && source?.kind !== 'web-original-excerpt') ||
        typeof source.text !== 'string' ||
        !Number.isSafeInteger(source.page) ||
        source.page < 1 ||
        !Number.isSafeInteger(source.pages) ||
        source.pages < source.page
      )
        continue;
      const url = originalWebLink(source.url, pdf);
      if (!url) continue;
      let parent: HTMLElement | null = target;
      if (pdf) {
        parent = target.querySelector('.linked-pdf-records');
        if (!parent) {
          parent = make('section', undefined, 'linked-pdf-records');
          parent.append(make('h4', '公开 PDF 原文页'));
          target.append(parent);
        }
      }
      const excerpt = make('details', undefined, 'web-source-excerpt');
      excerpt.append(
        make(
          'summary',
          url.hostname +
            (pdf ? ' · PDF 物理页 ' : ' · 原文摘录 ') +
            source.page +
            '/' +
            source.pages +
            (pdf ? (source.cited ? ' · 已引用' : ' · 已读，未引用') : '')
        )
      );
      const link = make('a', pdf ? '打开来源 PDF（可能更新）' : '打开原网页');
      if (pdf) url.hash = 'page=' + source.page;
      link.href = url.href;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.referrerPolicy = 'no-referrer';
      excerpt.append(link);
      if (source.kind === 'web-pdf-original-cell@1' && source.cell)
        excerpt.append(
          make(
            'p',
            [source.cell.caption, source.cell.rowLabel, source.cell.header, source.cell.unit].join(
              ' · '
            )
          )
        );
      excerpt.append(make('pre', source.text, 'web-source-text'));
      parent.append(excerpt);
    }
    if (!target.childElementCount)
      target.append(make('p', '暂时无法核对已读取的网页摘录。', 'muted'));
  }
  function isCurrent(entry: SourcesEntry) {
    const current = scope();
    return (
      current.project === entry.project &&
      current.conversation === entry.conversation &&
      current.selection === entry.selection &&
      entries.get(entry.messageId) === entry
    );
  }
  async function loadReadSources(entry: SourcesEntry) {
    if (entry.loading || !entry.project || !entry.conversation || !isCurrent(entry)) return;
    entry.loading = true;
    try {
      const value = await read(
        '/api/conversations/' +
          encodeURIComponent(entry.conversation) +
          '/messages/' +
          encodeURIComponent(entry.messageId) +
          '/sources'
      );
      if (!isCurrent(entry)) return;
      entry.value =
        value?.projectId === entry.project &&
        value.messageId === entry.messageId &&
        value.conversationId === entry.conversation
          ? value
          : { availability: 'unavailable' };
    } catch {
      if (isCurrent(entry)) entry.value = { availability: 'unavailable' };
    } finally {
      entry.loading = false;
      if (isCurrent(entry) && entry.open && entry.content?.isConnected)
        readSourcesContent(entry.content, entry.value);
      if (isCurrent(entry) && entry.inline?.length) hydrateInlineCitations(entry);
    }
  }
  function hydrateInlineCitations(entry: SourcesEntry) {
    for (const [span, ref, number] of entry.inline ?? []) {
      const row = (Array.isArray(entry.value?.readSources) ? entry.value.readSources : []).find(
        (source) =>
          source?.cited === true &&
          typeof source.text === 'string' &&
          (source.citationRef === ref ||
            (['web-pdf-original-page', 'web-pdf-original-cell@1'].includes(source.kind) &&
              'PDF:' + source.id === ref))
      );
      const pdf = ['web-pdf-original-page', 'web-pdf-original-cell@1'].includes(row?.kind ?? '');
      const url =
        row &&
        (!pdf || (Number.isSafeInteger(row.page) && row.page > 0)) &&
        originalWebLink(row.url, pdf);
      if (!url) {
        span.textContent = entry.value ? '［来源未能核对］' : '［核对中］';
        continue;
      }
      if (pdf) url.hash = 'page=' + row.page;
      const link = make('a', '[' + number + ']', 'inline-source');
      link.href = url.href;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.referrerPolicy = 'no-referrer';
      link.title = pdf
        ? '原 PDF 第 ' +
          row.page +
          ' 页' +
          (row.cell ? ' · ' + [row.cell.rowLabel, row.cell.header, row.cell.unit].join(' · ') : '')
        : row.text.slice(0, 140);
      span.replaceChildren(link);
    }
  }
  function detailsFor(messageId: string, inline: InlineCitation[] = []) {
    const details = make('details', undefined, 'research-progress read-web-sources');
    const content = make('div', undefined, 'research-progress-body');
    const current = scope();
    let entry = entries.get(messageId);
    if (
      !entry ||
      entry.selection !== current.selection ||
      entry.project !== current.project ||
      entry.conversation !== current.conversation
    ) {
      entry = {
        project: current.project,
        conversation: current.conversation,
        selection: current.selection,
        messageId,
        open: false
      };
      entries.set(messageId, entry);
    }
    entry.content = content;
    entry.inline = inline;
    if (inline.length) {
      hydrateInlineCitations(entry);
      if (!entry.value) void loadReadSources(entry);
    }
    details.append(
      make(
        'summary',
        current.linkedPdf ? '已读网页与 PDF（不等于已引用）' : '已读网页（不等于已引用）'
      ),
      content
    );
    details.open = entry.open;
    if (entry.open) readSourcesContent(content, entry.value);
    details.addEventListener('toggle', () => {
      if (!details.isConnected || entry.content !== content || !isCurrent(entry)) return;
      const opened = details.open && !entry.open;
      entry.open = details.open;
      if (opened) {
        readSourcesContent(content, entry.value);
        void loadReadSources(entry);
      }
    });
    return details;
  }
  return { details: detailsFor, reset: () => entries.clear() };
}
