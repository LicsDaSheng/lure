import { z } from 'zod';
import {
  type ArchiveChange,
  agentId,
  archiveChange,
} from '../../plugins/subagents/contract';
import {
  type ToolChunk,
  type ToolRequest,
  toolChunk,
  toolRequest,
} from '../../plugins/tools/contract';
import {
  type ChatImage,
  type ChatPage,
  type ChatSnapshot,
  type ChatUpdate,
  type CompactInput,
  chatChoice,
  chatImage,
  chatPage,
  chatProgress,
  chatProvider,
  chatSnapshot,
  compactInput,
  entryId,
  type ImageRef,
  imageRef,
  projectContext,
  type QueueInput,
  queueInput,
  type RecoveryInput,
  recoveryInput,
  type SendInput,
  type SessionList,
  sendInput,
  sessionList,
  sessionTarget,
  stopRequest,
  type ThinkingCatalog,
  thinkingCatalog,
  turn,
} from './chat';
import {
  type EnvironmentRequest,
  type EnvironmentResult,
  environmentJob,
  environmentRequest,
  environmentResult,
} from './environment';
import { code } from './errors';
import type { Status } from './events';
import {
  type FileBridge,
  fileContent,
  fileListing,
  fileRequest,
} from './files';
import {
  candidate,
  distillRequest,
  type LibraryPage,
  type LibraryRequest,
  libraryPage,
  libraryRequest,
  noteCall,
  noteResult,
} from './library';
import {
  catalogEntry,
  type DiscoverProvider,
  type DiscoveryResult,
  discoverProvider,
  discoveryResult,
  type ModelSnapshot,
  type ModelUsage,
  manualModelIds,
  modelId,
  modelSnapshot,
  modelUsage,
  oauthCredential,
  probeResult,
  providerId,
  type RefreshState,
  refreshState,
  type SaveProvider,
  saveProvider,
  selectedModelIds,
} from './models';
import {
  type GitStatus,
  gitStatus,
  type Project,
  type ProjectStatus,
  projectList,
  projectSelection,
  projectStatus,
  type WorkspaceOptions,
  workspaceOptions,
} from './projects';
import { type ProxySettings, proxySettings, proxyTestResult } from './proxy';
import { skillError, skillPolicy } from './skills';
export const preferences = z.strictObject({
  theme: z.enum(['light', 'dark']),
  transcriptDetail: z.literal([1, 2, 3, 4]),
  agentKnowledge: z.boolean(),
});
export type Preferences = z.infer<typeof preferences>;
export type TranscriptDetail = Preferences['transcriptDetail'];
export const health = z.strictObject({
  main: z.literal(true),
  agent: z.literal(true),
});
const requestId = z.uuid();

const projectTarget = z.strictObject({ projectId: z.uuid() });
export const command = z.discriminatedUnion('op', [
  z.strictObject({
    requestId,
    op: z.literal('environment.run'),
    params: environmentRequest,
  }),
  z.strictObject({
    requestId,
    op: z.literal('library.distill'),
    params: distillRequest,
  }),
  z.strictObject({
    requestId,
    op: z.literal('library.run'),
    params: libraryRequest,
  }),
  z.strictObject({ requestId, op: z.literal('proxy.get') }),
  z.strictObject({
    requestId,
    op: z.literal('proxy.update'),
    params: proxySettings,
  }),
  z.strictObject({
    requestId,
    op: z.literal('proxy.test'),
    params: proxySettings,
  }),
  z.strictObject({ requestId, op: z.literal('settings.get') }),
  z.strictObject({
    requestId,
    op: z.literal('settings.update'),
    params: preferences
      .partial()
      .refine((p) => Object.values(p).some((value) => value !== undefined)),
  }),
  z.strictObject({ requestId, op: z.literal('system.health') }),
  z.strictObject({
    requestId,
    op: z.literal('chat.list'),
  }),
  z.strictObject({
    requestId,
    op: z.literal('chat.history'),
    params: projectTarget.extend({
      sessionId: sessionTarget,
      waitFor: z.uuid().optional(),
    }),
  }),
  z.strictObject({
    requestId,
    op: z.literal('chat.older'),
    params: projectTarget.extend({
      agentId: agentId.optional(),
      sessionId: z.uuid(),
      maxEntryId: entryId,
    }),
  }),
  z.strictObject({
    requestId,
    op: z.literal('chat.toolDetail'),
    params: projectTarget.extend({
      agentId: agentId.optional(),
      sessionId: z.uuid(),
      request: toolRequest,
    }),
  }),
  z.strictObject({
    requestId,
    op: z.literal('chat.image'),
    params: projectTarget.extend({
      agentId: agentId.optional(),
      sessionId: z.uuid(),
      ref: imageRef,
    }),
  }),
  z.strictObject({
    requestId,
    op: z.literal('chat.manage'),
    params: projectTarget.extend({
      sessionId: z.uuid(),
      change: archiveChange,
    }),
  }),
  z.strictObject({
    requestId,
    op: z.literal('chat.compact'),
    params: compactInput,
  }),
  z.strictObject({
    requestId,
    op: z.literal('chat.send'),
    params: sendInput.safeExtend({ runId: z.uuid() }),
  }),
  z.strictObject({
    requestId,
    op: z.literal('chat.queue'),
    params: queueInput,
  }),
  z.strictObject({
    requestId,
    op: z.literal('chat.recover'),
    params: recoveryInput,
  }),
  z.strictObject({
    requestId,
    op: z.literal('chat.stop'),
    params: projectTarget.extend({
      runId: z.uuid(),
      sessionId: z.uuid().optional(),
    }),
  }),
  z.strictObject({ requestId, op: z.literal('chat.levels') }),
  z.strictObject({
    requestId,
    op: z.literal('projects.list'),
    params: z.strictObject({ status: projectStatus }).optional(),
  }),
  z.strictObject({
    requestId,
    op: z.literal('projects.setStatus'),
    params: projectTarget.extend({ status: projectStatus }),
  }),
  z.strictObject({
    requestId,
    op: z.literal('files.run'),
    params: fileRequest,
  }),
  z.strictObject({ requestId, op: z.literal('projects.open') }),
  z.strictObject({
    requestId,
    op: z.literal('projects.gitStatus'),
    params: projectTarget.extend({ sessionId: z.uuid().optional() }),
  }),
  z.strictObject({
    requestId,
    op: z.literal('projects.workspaces'),
    params: projectTarget,
  }),
  z.strictObject({ requestId, op: z.literal('models.get') }),
  z.strictObject({
    requestId,
    op: z.literal('models.usage'),
    params: z.strictObject({ id: providerId }),
  }),
  z.strictObject({
    requestId,
    op: z.literal('models.discover'),
    params: discoverProvider,
  }),
  z.strictObject({
    requestId,
    op: z.literal('models.probe'),
    params: z.strictObject({ id: providerId, modelId }),
  }),
  z.strictObject({
    requestId,
    op: z.literal('models.save'),
    params: saveProvider,
  }),
  z.strictObject({
    requestId,
    op: z.literal('models.test'),
    params: saveProvider,
  }),
  z.strictObject({
    requestId,
    op: z.literal('models.refresh'),
    params: z.strictObject({ id: providerId }),
  }),
  z.strictObject({
    requestId,
    op: z.literal('models.enable'),
    params: z.strictObject({ id: providerId, enabled: z.boolean() }),
  }),
  z.strictObject({
    requestId,
    op: z.literal('models.enableModel'),
    params: z.strictObject({ id: providerId, modelId, enabled: z.boolean() }),
  }),
  z.strictObject({
    requestId,
    op: z.literal('models.enableModels'),
    params: z.strictObject({
      id: providerId,
      modelIds: selectedModelIds.min(1),
      enabled: z.boolean(),
    }),
  }),
  z.strictObject({
    requestId,
    op: z.literal('models.setManualModels'),
    params: z.strictObject({ id: providerId, modelIds: manualModelIds }),
  }),
  z.strictObject({
    requestId,
    op: z.literal('models.setModelVision'),
    params: z.strictObject({
      id: providerId,
      modelId,
      vision: z.boolean().nullable(),
    }),
  }),
  z.strictObject({
    requestId,
    op: z.literal('models.disconnect'),
    params: z.strictObject({ id: providerId, remove: z.boolean() }),
  }),
  z.strictObject({ requestId, op: z.literal('models.login') }),
  z.strictObject({ requestId, op: z.literal('models.cancelLogin') }),
  z.strictObject({
    requestId,
    op: z.literal('models.submitCallback'),
    params: z.strictObject({ value: z.string().trim().min(1).max(8192) }),
  }),
]);
export type Command = z.infer<typeof command>;
export const response = z.discriminatedUnion('ok', [
  z.strictObject({
    requestId,
    ok: z.literal(true),
    value: z.union([
      environmentResult,
      preferences,
      libraryPage,
      candidate,
      proxySettings,
      proxyTestResult,
      health,
      modelSnapshot,
      modelUsage,
      discoveryResult,
      providerId,
      projectList,
      projectSelection,
      fileListing,
      fileContent,
      gitStatus,
      workspaceOptions,
      chatSnapshot,
      chatPage,
      toolChunk,
      chatImage,
      sessionList,
      thinkingCatalog,
      refreshState,
      z.boolean(),
      z.null(),
    ]),
  }),
  z.strictObject({ requestId, ok: z.literal(false), error: code }),
]);
export interface Bridge {
  files: FileBridge;
  environment(request: EnvironmentRequest): Promise<EnvironmentResult>;
  library: {
    subscribe?(listener: () => void): () => void;
    run(request: LibraryRequest): Promise<LibraryPage>;
    distill(
      request: z.infer<typeof distillRequest>,
    ): Promise<z.infer<typeof candidate>>;
  };
  chat: {
    list(): Promise<SessionList>;
    history(
      projectId: string,
      sessionId?: string | null,
      waitFor?: string,
    ): Promise<ChatSnapshot>;
    manage(
      projectId: string,
      sessionId: string,
      change: ArchiveChange,
    ): Promise<ChatSnapshot>;
    older(
      projectId: string,
      sessionId: string,
      maxEntryId: number,
      agentId?: number,
    ): Promise<ChatPage>;
    image(
      projectId: string,
      sessionId: string,
      ref: ImageRef,
      agentId?: number,
    ): Promise<ChatImage>;
    toolDetail(
      projectId: string,
      sessionId: string,
      request: ToolRequest,
      agentId?: number,
    ): Promise<ToolChunk>;
    send(input: SendInput & { runId: string }): Promise<ChatSnapshot>;
    queue(input: QueueInput): Promise<void>;
    recover(input: RecoveryInput): Promise<ChatSnapshot>;
    compact(input: CompactInput): Promise<ChatSnapshot>;
    stop(projectId: string, runId: string, sessionId?: string): Promise<void>;
    levels(): Promise<ThinkingCatalog>;
    subscribe(fn: (frame: ChatUpdate) => void): () => void;
  };
  system: {
    readonly version?: string;
    health(): Promise<z.infer<typeof health>>;
  };
  proxy: {
    get(): Promise<ProxySettings>;
    update(params: ProxySettings): Promise<ProxySettings>;
    test(params: ProxySettings): Promise<boolean>;
  };
  settings: {
    get(): Promise<Preferences>;
    update(params: Partial<Preferences>): Promise<Preferences>;
  };
  projects: {
    list(status?: ProjectStatus): Promise<Project[]>;
    setStatus(projectId: string, status: ProjectStatus): Promise<void>;
    open(): Promise<Project | null>;
    gitStatus(projectId: string, sessionId?: string): Promise<GitStatus>;
    workspaces(projectId: string): Promise<WorkspaceOptions>;
  };
  models: {
    get(): Promise<ModelSnapshot>;
    usage(id: string): Promise<ModelUsage>;
    discover(params: DiscoverProvider): Promise<DiscoveryResult>;
    probe(id: string, modelId: string): Promise<boolean>;
    save(params: SaveProvider): Promise<string>;
    test(params: SaveProvider): Promise<RefreshState>;
    refresh(id: string): Promise<void>;
    enable(id: string, enabled: boolean): Promise<void>;
    enableModel(id: string, modelId: string, enabled: boolean): Promise<void>;
    enableModels(
      id: string,
      modelIds: string[],
      enabled: boolean,
    ): Promise<void>;
    setManualModels(id: string, modelIds: string[]): Promise<void>;
    setModelVision(
      id: string,
      modelId: string,
      vision: boolean | null,
    ): Promise<void>;
    disconnect(id: string, remove: boolean): Promise<void>;
    login(): Promise<void>;
    cancelLogin(): Promise<void>;
    submitCallback(value: string): Promise<void>;
    subscribe(fn: () => void): () => void;
  };
  agent: { subscribe(fn: (value: Status) => void): () => void };
}
export const workerCommand = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('environment'),
    requestId,
    job: environmentJob,
  }),
  z.strictObject({ type: z.literal('environment-cancel'), requestId }),
  z.strictObject({
    type: z.literal('chat-probe'),
    requestId,
    modelId,
    provider: chatProvider,
  }),
  z.strictObject({
    type: z.literal('chat-distill'),
    requestId,
    modelId,
    provider: chatProvider,
    body: distillRequest.shape.body,
  }),
  z.strictObject({
    type: z.literal('note-result'),
    requestId,
    result: noteResult,
  }),
  z.strictObject({
    type: z.literal('proxy-apply'),
    requestId,
    config: proxySettings,
  }),
  z.strictObject({ type: z.literal('ping'), requestId }),
  z.strictObject({
    type: z.literal('chat-history'),
    requestId,
    dir: z.string().min(1),
  }),
  z.strictObject({
    type: z.literal('chat-older'),
    agentId: agentId.optional(),
    requestId,
    dir: z.string().min(1),
    maxEntryId: entryId,
  }),
  z.strictObject({
    type: z.literal('chat-tool-detail'),
    agentId: agentId.optional(),
    requestId,
    dir: z.string().min(1),
    request: toolRequest,
  }),
  z.strictObject({
    type: z.literal('chat-image'),
    agentId: agentId.optional(),
    requestId,
    dir: z.string().min(1),
    ref: imageRef,
  }),
  z.strictObject({
    type: z.literal('chat-manage'),
    requestId,
    dir: z.string().min(1),
    change: archiveChange,
  }),
  z.strictObject({
    type: z.literal('chat-compact'),
    requestId,
    dir: z.string().min(1),
    choice: chatChoice,
    provider: chatProvider,
  }),
  z.strictObject({
    type: z.literal('chat-send'),
    requestId,
    dir: z.string().min(1),
    input: turn,
    project: projectContext,
    existing: z.boolean(),
  }),
  z.strictObject({
    type: z.literal('chat-recover'),
    requestId,
    dir: z.string().min(1),
    action: recoveryInput.shape.action,
    recoveryId: recoveryInput.shape.recoveryId,
    project: projectContext.optional(),
    provider: chatProvider.optional(),
  }),
  z.strictObject({
    type: z.literal('chat-queue'),
    requestId,
    targetId: requestId,
    operation: queueInput.shape.operation,
    skillPolicy: skillPolicy.optional(),
  }),
  z.strictObject({
    type: z.literal('chat-stop'),
    requestId,
    reason: stopRequest.optional(),
  }),
  z.strictObject({ type: z.literal('chat-levels'), requestId }),
  z.strictObject({ type: z.literal('close') }),
  z.strictObject({ type: z.literal('codex-list'), requestId }),
  z.strictObject({ type: z.literal('codex-login'), requestId }),
  z.strictObject({
    type: z.literal('codex-renew'),
    requestId,
    credential: oauthCredential,
  }),
  z.strictObject({ type: z.literal('codex-cancel'), requestId }),
  z.strictObject({
    type: z.literal('codex-manual'),
    requestId,
    value: z.string().max(8192),
  }),
]);
export const workerReply = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('environment-result'),
    requestId,
    value: environmentResult.optional(),
  }),
  z.strictObject({
    type: z.literal('note-call'),
    requestId,
    targetId: z.uuid(),
    call: noteCall,
  }),
  z.strictObject({ type: z.literal('ready') }),
  z.strictObject({
    type: z.literal('proxy-applied'),
    requestId,
    ok: z.boolean(),
  }),
  z.strictObject({ type: z.literal('pong'), requestId }),
  z.strictObject({ type: z.literal('chat-ready'), requestId }),
  // 仅主进程可见。思考内容、工具参数和输出不随活动信号传输。
  z.strictObject({
    type: z.literal('chat-activity'),
    requestId,
    sequence: z.int().positive(),
    toolWaitMs: z.int().nonnegative().max(2_147_483_647),
  }),
  chatProgress.extend({
    type: z.literal('chat-progress'),
    requestId,
  }),
  z.strictObject({
    type: z.literal('chat-result'),
    requestId,
    value: z.union([
      chatSnapshot,
      chatPage,
      toolChunk,
      chatImage,
      thinkingCatalog,
      candidate,
      probeResult,
      z.null(),
    ]),
  }),
  z.strictObject({
    type: z.literal('chat-failed'),
    requestId,
    reason: z.enum(['storage', ...skillError.options]).optional(),
  }),
  z.strictObject({
    type: z.literal('codex-browser'),
    requestId,
    url: z.string().max(8192),
  }),
  z.strictObject({ type: z.literal('codex-prompt'), requestId }),
  z.strictObject({
    type: z.literal('codex-result'),
    requestId,
    value: z.union([z.array(catalogEntry).max(5000), oauthCredential]),
  }),
  z.strictObject({
    type: z.literal('codex-failed'),
    requestId,
    reason: z.enum(['auth', 'unavailable']),
  }),
]);

export type WorkerCommand = z.infer<typeof workerCommand>;
export type WorkerReply = z.infer<typeof workerReply>;
