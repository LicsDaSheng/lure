import { BACKGROUND_CONTEXT as ctx } from '@earendil-works/chord/context';
import {
  calculateContextTokens,
  estimateMessageTokens,
} from '@earendil-works/pi-ai/utils/estimate';
import {
  CompactionEntry,
  type ContextView,
  type Conversation,
  DEFAULT_COMPACTION_POLICY,
  defineDoc,
  type EntryId,
  type Harness,
  LiveDoc,
  type LiveState,
} from '@earendil-works/pi-durable';
import {
  type ChatChoice,
  type ContextUsage,
  fallbackContextWindow,
} from '../shared/chat';
import { inputChoice } from './skills/input';

// 模型配置与输入一同提交。用量仅是按末条记录校验的缓存，不保存任何消息、图片或凭据。
export const ContextDoc = defineDoc<{
  choice?: ChatChoice;
  through?: number;
  tokens?: number;
  compactions?: number;
}>({
  kind: 'lure.context',
  version: 1,
  scope: 'conversation',
  history: 'latest',
  fork: 'initial',
  initial: () => ({}),
  checkpointWhen: () => true,
});

export function compactionPolicy(
  window = fallbackContextWindow,
  manual = false,
) {
  const defaults = DEFAULT_COMPACTION_POLICY;
  return {
    enabled: true,
    reserveTokens: Math.min(defaults.reserveTokens, Math.floor(window / 6)),
    keepRecentTokens: Math.min(
      manual ? 4096 : defaults.keepRecentTokens,
      Math.floor(window / 4),
    ),
    backgroundTokens: Math.min(
      defaults.backgroundTokens,
      Math.floor(window / 5),
    ),
  };
}

// 与 Durable 的阈值判断一致：摘要前的 usage 包含已移除的前缀，不能继续作为基数。
export function activeTokens(view: ContextView) {
  const head = view.head?.id ?? -1;
  let tokens = 0;
  for (let i = view.contributions.length - 1; i >= 0; i--) {
    const messages = view.contributions[i] ?? [];
    for (let j = messages.length - 1; j >= 0; j--) {
      const message = messages[j];
      if (!message) continue;
      if (message.role === 'assistant' && (view.entries[i]?.id ?? -1) > head) {
        const measured = calculateContextTokens(message.usage);
        if (Number.isSafeInteger(measured) && measured > 0)
          return tokens + measured;
      }
      tokens += estimateMessageTokens(message);
    }
  }
  return tokens;
}

// 仅在出现新的 head 后扫描新增的原始记录，计数不包括失败、过期或无可压缩内容的请求。
async function countSince(root: Conversation, after: number, head: EntryId) {
  let count = 0;
  const range = { minEntryId: (after + 1) as EntryId, maxEntryId: head };
  let page = await root.entries(range, 100, undefined, ctx);
  while (true) {
    for (const entry of page.items) if (CompactionEntry.is(entry)) count++;
    if (!page.next) return count;
    page = await root.entries(range, 100, page.next, ctx);
  }
}

// 旧库没有 ContextDoc。一次工具轮可能跨越多页，不能从最新一页推断原模型不存在。
async function priorChoice(root: Conversation, before: number) {
  const range = { maxEntryId: before as EntryId };
  let page = await root.entries(range, 100, undefined, ctx);
  while (true) {
    const input = page.items.find(
      (e) => e.kind === 'lure.input' || e.kind === 'lure.followUp',
    );
    if (input || !page.next) return inputChoice(input?.data);
    page = await root.entries(range, 100, page.next, ctx);
  }
}

export async function contextSnapshot(
  harness: Harness,
  root: Conversation,
  last: number,
  before: number | undefined,
  pageChoice: ChatChoice | undefined,
  save: boolean,
) {
  const cached = await harness.snapshot(ContextDoc, root.id, ctx);
  const choice =
    cached?.choice ??
    pageChoice ??
    (before !== undefined ? await priorChoice(root, before) : undefined);
  const live = await harness.snapshot(LiveDoc, root.id, ctx);
  const failed = !!live?.compactionFailure;
  let tokens = cached?.tokens;
  let compactions = cached?.compactions ?? 0;
  const through = cached?.through ?? 0;
  if (tokens === undefined || through !== last) {
    const view = await root.context(ctx);
    tokens = activeTokens(view);
    if (view.head && view.head.id > through)
      compactions += await countSince(root, through, view.head.id);
    if (save) {
      const data = {
        through: last,
        tokens,
        compactions,
        ...(choice && { choice }),
      };
      await root.commit(async (tx) => {
        Object.assign(await tx.doc(ContextDoc, root.id), data);
      }, ctx);
    }
  }
  return {
    choice,
    context: { tokens, compactions, ...(failed && { failed }) },
  };
}

// 只在提交了新记录时刷新估算；流式正文、心跳和重复状态不读取上下文。
export async function liveContext(harness: Harness, root: Conversation) {
  const cached = await harness.snapshot(ContextDoc, root.id, ctx);
  let through = cached?.through ?? 0;
  let compactions = cached?.compactions ?? 0;
  let tokens = cached?.tokens;
  let previous = '';
  return async (
    last: number,
    live: LiveState,
  ): Promise<ContextUsage | undefined> => {
    if (last !== through || tokens === undefined) {
      const view = await root.context(ctx);
      tokens = activeTokens(view);
      if (view.head && view.head.id > through)
        compactions += await countSince(root, through, view.head.id);
      through = Math.max(
        last,
        view.head?.id ?? 0,
        view.entries.at(-1)?.id ?? 0,
      );
    }
    const compacting = live.compactions?.at(-1)?.trigger;
    const failed = !!live.compactionFailure;
    const key = `${tokens}:${compactions}:${compacting}:${failed}`;
    if (previous === key) return;
    previous = key;
    return {
      tokens,
      compactions,
      ...(compacting && { compacting }),
      ...(failed && { failed }),
    };
  };
}

// waitForIdle 不等待后台预压缩。关闭 Harness 前等它落盘，否则下次打开会误报任务中断。
export async function finishCompactions(harness: Harness, root: Conversation) {
  const live = await harness.snapshot(LiveDoc, root.id, ctx);
  for (const { taskId } of live?.compactions ?? []) {
    const { outcome } = (await harness.waitForTask(taskId, ctx)).state;
    if (
      outcome.status === 'completed' &&
      outcome.result.submissionId !== undefined
    ) {
      const submission = await harness.submission(
        outcome.result.submissionId,
        ctx,
      );
      await submission?.wait(ctx);
    }
  }
}
