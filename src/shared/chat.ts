import { z } from 'zod';
import {
  agentAction,
  agentControl,
  agentId,
  agentInfo,
  agentRef,
  delegation,
  sender,
} from '../../plugins/subagents/contract';
import {
  contextRef,
  detailRef,
  editChanges,
  nestedPage,
} from '../../plugins/tools/contract';
import { mcpProgram, sshMachine } from './environment';
import { reference } from './library';
import { modelId, providerId, providerKind } from './models';
import { workspaceChoice } from './projects';
import { type SkillRef, skillPolicy, skillRefs } from './skills';

export const thinkingLevel = z.enum([
  'off',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
]);
export type Thinking = z.infer<typeof thinkingLevel>;
export const thinkingCatalog = z.strictObject({
  levels: z.array(
    z.strictObject({
      kind: providerKind,
      modelId,
      levels: z.array(thinkingLevel).min(1),
      vision: z.boolean().optional(),
      fastMode: z.boolean().optional(),
      contextWindow: z.int().positive().optional(),
    }),
  ),
});
export type ThinkingCatalog = z.infer<typeof thinkingCatalog>;
export function levelsFor(
  catalog: ThinkingCatalog,
  kind: z.infer<typeof providerKind>,
  id: string,
): Thinking[] {
  if (kind === 'openai_compatible') return ['off', 'low', 'medium', 'high'];
  return (
    catalog.levels.find((row) => row.kind === kind && row.modelId === id)
      ?.levels ?? ['off']
  );
}
// 与 Agent 注册未收录模型时使用的窗口保持一致，不代表网关实测值。
export const fallbackContextWindow = 128000;
export const chatChoice = z.strictObject({
  providerId,
  modelId,
  thinking: thinkingLevel,
  fastMode: z.boolean().optional(),
});
export type ChatChoice = z.infer<typeof chatChoice>;
export function supportsFastMode(
  catalog: ThinkingCatalog,
  kind: z.infer<typeof providerKind>,
  id: string,
) {
  return (
    kind === 'openai_codex' &&
    catalog.levels.some(
      (row) => row.kind === kind && row.modelId === id && row.fastMode,
    )
  );
}
export function supportsImages(
  catalog: ThinkingCatalog,
  kind: z.infer<typeof providerKind>,
  id: string,
  gatewayVision = false,
) {
  // 同名模型在不同网关上的能力可能不同，不能按 kind + id 查内置目录。
  if (kind === 'openai_compatible') return gatewayVision;
  const model = catalog.levels.find(
    (row) => row.kind === kind && row.modelId === id,
  );
  // 未注册的模型按纯文本处理；已注册但缺少字段表示旧版 Agent，不能认定模型不支持。
  return model ? model.vision : false;
}

export const maxImages = 4;
export const maxImageBytes = 20 * 1024 * 1024;
export const imageType = z.enum([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
]);
export const chatImage = z.strictObject({
  mimeType: imageType,
  data: z
    .string()
    .min(4)
    .max(Math.ceil(maxImageBytes / 3) * 4)
    .base64()
    .refine(
      (data) =>
        (data.length / 4) * 3 -
          (data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0) <=
        maxImageBytes,
    ),
});
export type ChatImage = z.infer<typeof chatImage>;
const imageCount = z.int().positive().max(maxImages).optional();
const index = z.int().nonnegative().lt(maxImages);
const numericId = z.string().regex(/^\d{1,16}$/);
export const imageRef = z.union([
  z.strictObject({ kind: z.literal('active'), id: z.uuid(), index }),
  z.strictObject({ kind: z.enum(['entry', 'queued']), id: numericId, index }),
]);
export type ImageRef = z.infer<typeof imageRef>;
const text = z.string().max(64000);
// Durable 用户条目和排队条目共用的展示元数据。正文快照只写入模型消息。
export const skillInputData = z.strictObject({
  choice: chatChoice,
  skills: skillRefs,
  text,
});
const skills = skillRefs.optional();
const inputFields = {
  text,
  skills,
  images: z.array(chatImage).min(1).max(maxImages).optional(),
};
function validInput(input: {
  text: string;
  images?: ChatImage[];
  skills?: SkillRef[];
  target?: number;
  continueId?: string;
}) {
  if (input.skills && (input.continueId || input.target)) return false;
  return input.images
    ? !input.continueId
    : !!input.text.trim() || !!input.skills?.length;
}
export function sessionTitle(text: string, skills?: SkillRef[]) {
  const title =
    text.trim() || skills?.map((skill) => `@${skill.name}`).join(' ') || '';
  return (
    Array.from(title.replace(/\s+/g, ' ')).slice(0, 60).join('') || '图片消息'
  );
}
export const sessionList = z.array(
  z.strictObject({
    id: z.uuid(),
    projectId: z.uuid(),
    title: z.string(),
    updated: z.int().min(0).max(8_640_000_000_000_000).optional(),
    activity: z.enum(['running', 'failed', 'recovery', 'completed']).optional(),
    retrying: z.boolean().optional(),
    workspaceId: z.uuid().optional(),
    worktreePath: z.string().min(1).optional(),
  }),
);
export type SessionList = z.infer<typeof sessionList>;
// 未指定时进入最近的对话；null 明确表示新对话，不得回退到历史。
export const sessionTarget = z.uuid().nullable().optional();
const continueId = z.string().min(1).max(128).optional();
const executionOptions = {
  target: agentId.optional(),
  maxTurns: z.int().positive().optional(),
  continueId,
};
export type ExecutionOptions = Pick<
  SendInput,
  'maxTurns' | 'continueId' | 'target'
>;
export const sendInput = chatChoice
  .extend({
    sessionId: sessionTarget,
    references: z.array(reference).min(1).max(4).optional(),
    workspace: workspaceChoice.optional(),
    projectId: z.uuid(),
    ...inputFields,
    ...executionOptions,
  })
  .refine(validInput)
  .refine((input) => !input.workspace || input.sessionId === null)
  .refine((input) => !input.skills || input.workspace?.kind !== 'new')
  .refine(
    (input) =>
      !input.target ||
      (!!input.sessionId &&
        !input.images &&
        !input.references &&
        !input.continueId),
  );
export type SendInput = z.infer<typeof sendInput>;
const mode = z.enum(['steer', 'followUp']);
const queuedMessage = z
  .strictObject({ id: numericId, mode, text, imageCount, skills })
  .refine((item) => !!item.text.trim() || !!item.imageCount || !!item.skills);
export type QueuedMessage = z.infer<typeof queuedMessage>;
export const queueOperation = z.union([
  z
    .strictObject({
      mode,
      ...inputFields,
      references: z.array(reference).min(1).max(4).optional(),
    })
    .refine(validInput),
  z.strictObject({ mode: z.literal('withdraw'), id: numericId }),
]);
export type QueueOperation = z.infer<typeof queueOperation>;
export const queueInput = z.strictObject({
  projectId: z.uuid(),
  sessionId: z.uuid(),
  runId: z.uuid(),
  operation: queueOperation.or(agentControl),
});
export type QueueInput = z.infer<typeof queueInput>;
// 错误正文可能含网关地址、请求内容和凭据，跨进程只传分类。
const modelError = z.enum([
  'network',
  'timeout',
  'rate_limit',
  'service',
  'auth',
  'quota',
]);
export type ModelError = z.infer<typeof modelError>;
const modelRetry = z.strictObject({
  phase: z.enum(['waiting', 'retrying']),
  attempt: z.int().positive(),
  maxRetries: z.int().positive(),
  retryAt: z.int().nonnegative().optional(),
  reason: modelError.optional(),
});
export type ModelRetry = z.infer<typeof modelRetry>;
// 每次模型回复只在首条正文或工具记录上标注一次。快照只传分区大小和历史引用。
const modelCall = z.strictObject({
  modelId: z.string(),
  retries: z.int().positive().optional(),
  durationMs: z.number().optional(),
  prompt: z
    .strictObject({
      contextChars: z.int().nonnegative().optional(),
      contextRef: contextRef.optional(),
      projectChars: z.int().nonnegative().optional(),
      skillChars: z.int().nonnegative().optional(),
      skillCount: z.int().nonnegative().optional(),
      toolsAdded: z.int().nonnegative(),
    })
    .optional(),
});
export type ModelCall = z.infer<typeof modelCall>;
export const toolRecord = z.strictObject({
  id: z.string(),
  modelCall: modelCall.optional(),
  role: z.literal('tool'),
  agent: agentRef.optional(),
  agentAction: agentAction.optional(),
  delegation: delegation.optional(),
  name: z.string().min(1).max(256),
  path: z.string().max(512),
  status: z.enum(['pending', 'running', 'success', 'failed', 'unconfirmed']),
  text: z.string().max(200),
  preview: z.string().max(4096).optional(),
  description: z.string().max(512).optional(),
  changes: editChanges.optional(),
  detailRef: detailRef.optional(),
  commandRef: detailRef.optional(),
  codemode: z
    .strictObject({
      scriptRef: detailRef,
      callsRef: detailRef.optional(),
      timeoutMs: z.int().positive().optional(),
      maxOutputTokens: z.int().positive().optional(),
      coverage: z.enum(['complete', 'partial', 'unavailable']),
      total: z.int().nonnegative(),
      failed: z.int().nonnegative(),
      cancelled: z.int().nonnegative(),
      unconfirmed: z.int().nonnegative(),
      hiddenWrites: z.int().nonnegative(),
      calls: nestedPage,
    })
    .optional(),
  offset: z.int().positive().optional(),
  limit: z.int().positive().optional(),
  fileError: z.string().max(4096).optional(),
  fullOutputPath: z.string().max(4096).optional(),
  // SDK 自身已截断的部分不能通过历史分页恢复。
  outputLimited: z.boolean().optional(),
  editError: z.string().max(4096).optional(),
  commandError: z.string().max(4096).optional(),
  durationMs: z.number().optional(),
  truncated: z.boolean().optional(),
});
export type ToolRecord = z.infer<typeof toolRecord>;
const thoughtRecord = z.strictObject({
  id: z.string(),
  role: z.literal('thought'),
  text: z.string().trim().min(1),
});
const compactReason = z.enum(['manual', 'threshold', 'overflow']);
export const chatMessage = z.union([
  z.strictObject({
    role: z.literal('compaction'),
    id: z.string(),
    text: z.string(),
    reason: compactReason,
  }),
  toolRecord,
  thoughtRecord,
  z.strictObject({
    id: z.string(),
    role: z.enum(['user', 'assistant']),
    sender: sender.optional(),
    text: z.string(),
    imageCount,
    skills,
    modelId: z.string().optional(),
    modelCall: modelCall.optional(),
  }),
]);
const contextUsage = z.strictObject({
  tokens: z.int().nonnegative(),
  compactions: z.int().nonnegative(),
  compacting: compactReason.optional(),
  failed: z.boolean().optional(),
});
export type ContextUsage = z.infer<typeof contextUsage>;
export const chatProgress = z.strictObject({
  agents: z.array(agentInfo).optional(),
  mainIdle: z.boolean().optional(),
  partial: z.string(),
  context: contextUsage.optional(),
  // 增量帧省略表示不变，null 清除当前重试或思考（提交后由 records 接替）。
  retry: modelRetry.nullish(),
  thought: thoughtRecord.extend({ streaming: z.boolean() }).nullish(),
  records: z.array(chatMessage).optional(),
  queued: z.array(queuedMessage).optional(),
});
export type ChatProgress = z.infer<typeof chatProgress>;
export const projectContext = z.strictObject({
  projectRoot: z.string().min(1),
  // 由主进程提供可用资源，渲染层仅提交主对话的选择。
  agentModels: z.array(modelId).optional(),
  agentWorktrees: z
    .array(z.strictObject({ id: z.uuid(), path: z.string().min(1) }))
    .optional(),
  machine: sshMachine.optional(),
  mcp: mcpProgram.optional(),
  agentKnowledge: z.boolean().optional(),
  skillPolicy: skillPolicy.optional(),
});
export type ProjectContext = z.infer<typeof projectContext>;
const recoveryAction = z.enum(['resume', 'discard']);
export const activeRun = chatProgress.extend({
  id: z.uuid(),
  imageCount,
  skills,
  text: z.string(),
  stopping: z.boolean(),
  action: recoveryAction.or(z.literal('compact')).optional(),
  sequence: z.number().int().nonnegative(),
});
export type ActiveRun = z.infer<typeof activeRun>;
export const entryId = z.int().nonnegative();
export const chatPage = z.strictObject({
  messages: z.array(chatMessage),
  truncated: z.boolean(),
  olderEntryId: entryId.optional(),
});
export type ChatPage = z.infer<typeof chatPage>;
export const stopRequest = z.enum(['manual', 'idle_timeout']);
export type StopRequest = z.infer<typeof stopRequest>;
export const interruption = z.enum([
  'heartbeat_timeout',
  'worker_crashed',
  'stop_timeout',
]);
export type Interruption = z.infer<typeof interruption>;
export const stopReason = z.union([stopRequest, interruption]);
export const chatSnapshot = chatPage.extend({
  agents: z.array(agentInfo).optional(),
  context: contextUsage.optional(),
  compactResult: z.enum(['done', 'skipped', 'failed', 'aborted']).optional(),
  stopReason: stopReason.optional(),
  sessionId: sessionTarget,
  active: activeRun.optional(),
  pendingFollowUps: z.int().positive().optional(),
  skippedFollowUps: z.int().positive().optional(),
  choice: chatChoice.optional(),
  state: z.enum(['idle', 'failed', 'aborted', 'recovery']),
  failure: z
    .enum([
      'turn_limit',
      'model_error',
      'context_overflow',
      'no_model',
      'reset',
      'faulted',
      'orphaned',
      'interrupted',
      'restart_limit',
      'nothing_to_answer',
    ])
    .optional(),
  continueId,
  modelError: modelError.optional(),
  retries: z.int().positive().optional(),
  turns: z.int().positive().optional(),
  recoveryId: z.string().min(1).max(256).optional(),
});
export type ChatSnapshot = z.infer<typeof chatSnapshot>;
export const compactInput = z.strictObject({
  projectId: z.uuid(),
  sessionId: z.uuid(),
  runId: z.uuid(),
  providerId,
  modelId,
});
export type CompactInput = z.infer<typeof compactInput>;
export const recoveryInput = z.strictObject({
  projectId: z.uuid(),
  sessionId: z.uuid(),
  runId: z.uuid(),
  action: recoveryAction,
  recoveryId: z.string().min(1).max(256),
});
export type RecoveryInput = z.infer<typeof recoveryInput>;
export const chatEvent = chatProgress.extend({
  stopping: z.literal(true).optional(),
  sessionId: z.uuid(),
  sequence: activeRun.shape.sequence,
  projectId: z.uuid(),
  runId: z.uuid(),
});
export type ChatEvent = z.infer<typeof chatEvent>;
// The preload replica already has the previous revision. Do not copy every tool through
// contextBridge for one output change. A shape change or sequence gap uses a full array.
export type ChatUpdate = ChatEvent & {
  replacements?: [number, ChatSnapshot['messages'][number]][];
};
// 以下类型仅用于主进程与 Agent 之间的私有请求。
export const chatProvider = z
  .strictObject({
    kind: providerKind,
    id: providerId,
    baseUrl: z.string().nullable(),
    key: z.string(),
    visionModels: z.array(modelId).optional(),
  })
  .refine((p) => p.kind === 'openai_compatible' || p.key.length > 0);
export type ChatProvider = z.infer<typeof chatProvider>;
export const turn = z
  .strictObject({
    provider: chatProvider,
    ...chatChoice.omit({ providerId: true }).shape,
    ...inputFields,
    ...executionOptions,
  })
  .refine(validInput);
export type Turn = z.infer<typeof turn>;
