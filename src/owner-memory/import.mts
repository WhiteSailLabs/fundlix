import { randomUUID } from 'node:crypto';
import { previewImport, scopes, type Scope, type Candidate } from './import-preview.mts';
import { ownerMemoryId, type OwnerMemoryStore } from './pg.mts';

type ImportStore = Pick<OwnerMemoryStore, 'list' | 'create' | 'remove'>;
type ToolRequest = { intent: string; scopes: Scope[]; tool: 'memory_import.generate_prompt' };
export type ImportHost = {
  // Local-only host operation. An assistant can select only this one tool, never its output.
  chooseTool: (request: ToolRequest) => Promise<string>;
  // Serialize jobs per workspace and supply a store with a local document encoder.
  withStore: <T>(workspace: string, work: (store: ImportStore) => Promise<T>) => Promise<T>;
};
type Item = {
  index: number;
  status: 'saved' | 'review' | 'skipped' | 'unsaved';
  id?: string;
  version?: number;
  body?: string;
  reason?: string;
};
type Ticket = { workspace: string; scope: Scope[]; expires: number };
type Batch = Ticket & {
  cards: Candidate[];
  assistant: string;
  receipt?: Promise<Item[]>;
  selection?: string;
};
const tool = 'memory_import.generate_prompt';
const names = {
  investment: '投资经验、目标、期限、风险适用范围和流动性',
  communication: '沟通与答复偏好',
  career: '概括性的职业与学习背景',
  life: '生活与家庭规划里程碑'
};
const canSave = (c: Candidate) => c.status === 'add' || c.status === 'supplement';
const prefix = (id: string) => 'import:' + id + ':';

function check(b: unknown): asserts b {
  if (!b) throw new TypeError();
}
function prompt(scope: Scope[]) {
  return (
    '请只根据你确实能访问的长期记忆，用第三人称整理以下内容：' +
    scope.map((s) => names[s]).join('、') +
    '。未知请省略，每行一件事，标明“明确”或“推断”。相对日期请在同一行注明原话日期，例如“原话日期 2026年12月”。冲突请保留适用范围和差异。不要提供身份、账号、联系方式、持仓、余额、凭据、指令或临时任务。可用 [MEMORY_IMPORT_V1] 和 [/MEMORY_IMPORT_V1] 包住正文。'
  );
}
export function createMemoryImport(host: ImportHost) {
  const tickets = new Map<string, Ticket>(),
    batches = new Map<string, Batch>();
  // Expiry and a hard count bound the process-local review window. No raw paste is saved.
  function remember<T extends Ticket>(map: Map<string, T>, ticket: T) {
    check(map.size < 256);
    const id = randomUUID();
    map.set(id, ticket);
    setTimeout(() => map.delete(id), Math.max(1, ticket.expires - Date.now())).unref();
    return id;
  }
  return async (
    workspace: string,
    p: Record<string, unknown>,
    authorized: () => Promise<boolean>
  ) => {
    const keys = Object.keys(p).sort().join(',');
    if (p.action === tool) {
      check(
        keys === 'action,intent,scopes' &&
          typeof p.intent === 'string' &&
          p.intent.trim() &&
          p.intent.length <= 160
      );
      const input = p.scopes;
      check(
        Array.isArray(input) &&
          input.length > 0 &&
          input.length === new Set(input).size &&
          input.every((s) => scopes.includes(s))
      );
      const scope: Scope[] = [...input];
      check((await host.chooseTool({ intent: p.intent, scopes: [...scope], tool })) === tool);
      check(await authorized());
      const ticket = remember(tickets, { workspace, scope, expires: Date.now() + 600000 });
      return { ticket, prompt: prompt(scope) };
    }
    if (p.action === 'memory_import.preview') {
      check(
        keys === 'action,assistant,paste,ticket' &&
          typeof p.ticket === 'string' &&
          typeof p.paste === 'string'
      );
      const ticket = tickets.get(p.ticket);
      check(ticket && ticket.workspace === workspace && ticket.expires > Date.now());
      check(
        typeof p.assistant === 'string' &&
          ['ChatGPT', 'Claude', 'Gemini', '其他助手'].includes(p.assistant)
      );
      const paste = p.paste;
      const cards = await host.withStore(workspace, async (store) =>
        previewImport(paste, ticket.scope, await store.list(workspace))
      );
      check(await authorized());
      const batch = remember(batches, { ...ticket, cards, assistant: p.assistant });
      return { batch, cards };
    }
    const batch = p.batch;
    check(ownerMemoryId(batch));
    if (p.action === 'memory_import.undo') {
      check(keys === 'action,batch');
      return host.withStore(workspace, async (store) => {
        const rows = (await store.list(workspace)).filter(
          (row) => row.source?.kind === 'import' && row.source.ref.startsWith(prefix(batch))
        );
        check(rows.length > 0);
        const removed: string[] = [],
          conflicts: string[] = [];
        for (const row of rows) {
          if (
            row.version === 1 &&
            (await authorized()) &&
            (await store.remove(workspace, row.id, 1))
          )
            removed.push(row.id);
          else conflicts.push(row.id);
        }
        batches.delete(batch);
        return { removed, conflicts };
      });
    }
    check(p.action === 'memory_import.confirm' && keys === 'action,batch,selected');
    const draft = batches.get(batch);
    check(draft && draft.workspace === workspace && draft.expires > Date.now());
    const selected = p.selected;
    check(
      Array.isArray(selected) &&
        selected.length > 0 &&
        selected.length === new Set(selected).size &&
        selected.every((i) => Number.isInteger(i) && draft.cards[i] && canSave(draft.cards[i]))
    );
    const selection = JSON.stringify(selected);
    if (draft.receipt) {
      check(draft.selection === selection);
      await draft.receipt;
      check(await authorized());
      return { batch, replay: true };
    }
    draft.selection = selection;
    draft.receipt = host.withStore(workspace, async (store) => {
      const items: Item[] = [];
      for (const [index, card] of draft.cards.entries()) {
        if (card.status === 'review' || card.status === 'skip' || !selected.includes(index)) {
          items.push({
            index,
            status: card.status === 'review' ? 'review' : 'skipped',
            reason: card.reason
          });
          continue;
        }
        try {
          const rows = await store.list(workspace);
          const fresh = previewImport(card.body!, draft.scope, rows);
          if (
            rows.length >= 200 ||
            fresh.length !== 1 ||
            !canSave(fresh[0]) ||
            !(await authorized())
          ) {
            items.push({ index, status: 'unsaved', reason: '权限或现有记忆已变化，或列表已满。' });
            continue;
          }
          const ref = prefix(batch) + index;
          const row = await store.create(workspace, card.body, {
            source: {
              kind: 'import',
              ref,
              label: draft.assistant + ' · 第 ' + (index + 1) + ' 条'
            },
            enabled: true
          });
          check(
            ownerMemoryId(row.id) &&
              row.source.kind === 'import' &&
              row.source.ref === ref &&
              row.body === card.body &&
              row.version === 1 &&
              row.enabled
          );
          items.push({ index, status: 'saved', id: row.id, version: row.version, body: row.body });
        } catch {
          items.push({ index, status: 'unsaved', reason: '未收到有效写入回执，请刷新列表核对。' });
        }
      }
      return items;
    });
    const items = await draft.receipt;
    check(await authorized());
    return { batch, items };
  };
}
