import { setGlobalProxyFromEnv } from 'node:http';
import { type ChatProgress, stopRequest } from '../shared/chat';
import { workerCommand } from '../shared/ipc';
import { proxyRuntime, proxySettings } from '../shared/proxy';
import { SkillFailure } from '../shared/skills';
import { RunActivity } from './activity';
import {
  capabilities,
  compactChat,
  distill,
  manageAgent,
  type QueueHandler,
  readChat,
  readImage,
  readOlder,
  readToolDetail,
  recoverChat,
  sendChat,
} from './chat';
import { codex } from './codex';
import { EnvironmentManager } from './environment/manager';
import { probeModel } from './model-probe';
import { NoteClient } from './notes';
import { probe } from './runtime';

const port = process.parentPort;
async function start() {
  const applyProxy = proxyRuntime(setGlobalProxyFromEnv);
  if (process.env.LURE_PROXY_SETTINGS) {
    applyProxy(
      proxySettings.parse(JSON.parse(process.env.LURE_PROXY_SETTINGS)),
    );
    delete process.env.LURE_PROXY_SETTINGS;
  }
  const path = process.argv[2];
  if (!path) throw Error('缺少验证目录');
  const { calls, text } = await probe(path);
  if (calls !== 1 || text !== '离线验证成功') throw Error('历史验证失败');
  const environments = new EnvironmentManager(process.argv[3] ?? path, {
    force: process.env.LURE_LOCAL_PI_ENV === '1',
    daemons: process.argv[4],
  });
  const requests = new Map<string, AbortController>();
  const notes = new NoteClient((message) => port.postMessage(message));
  const oauth = codex((reply) => port.postMessage(reply));
  const jobs = new Map<
    string,
    { cancel: AbortController; done: Promise<void>; queue?: QueueHandler }
  >();
  const writers = new Set<string>();
  let closing = false;
  port.on('message', ({ data }) => {
    const parsed = workerCommand.safeParse(data);
    if (!parsed.success || closing) return;
    const cmd = parsed.data;
    if (cmd.type === 'environment-cancel')
      return requests.get(cmd.requestId)?.abort();
    if (cmd.type === 'environment') {
      const { requestId, job } = cmd;
      const cancel = new AbortController();
      requests.set(requestId, cancel);
      const reply = (value?: unknown) => {
        requests.delete(requestId);
        if (!closing && !cancel.signal.aborted)
          port.postMessage({ type: 'environment-result', requestId, value });
      };
      void environments.execute(job, cancel.signal).then(reply, () => reply());
      return;
    }
    if (cmd.type === 'note-result')
      return notes.receive(cmd.requestId, cmd.result);
    if (cmd.type === 'close') {
      closing = true;
      oauth.close();
      for (const controller of requests.values()) controller.abort();
      for (const job of jobs.values()) job.cancel.abort();
      void Promise.allSettled([...jobs.values()].map((job) => job.done))
        .then(() => environments.close())
        .finally(() => process.exit(0));
    } else if (cmd.type === 'proxy-apply') {
      let ok = false;
      try {
        applyProxy(cmd.config);
        ok = true;
      } catch {
        /* 通知主进程保留旧配置 */
      }
      port.postMessage({ type: 'proxy-applied', requestId: cmd.requestId, ok });
    } else if (cmd.type === 'ping')
      port.postMessage({ type: 'pong', requestId: cmd.requestId });
    else if (cmd.type === 'chat-stop')
      jobs.get(cmd.requestId)?.cancel.abort(cmd.reason);
    else if (cmd.type === 'chat-queue') {
      const { requestId, targetId, operation } = cmd;
      const queue = jobs.get(targetId)?.queue;
      const fail = (error?: unknown) =>
        port.postMessage({
          type: 'chat-failed',
          requestId,
          ...(error instanceof SkillFailure && { reason: error.code }),
        });
      if (!queue) return fail();
      void queue(operation, cmd.skillPolicy).then(
        () => port.postMessage({ type: 'chat-result', requestId, value: null }),
        fail,
      );
    } else if (cmd.type === 'chat-distill' || cmd.type === 'chat-probe') {
      const { requestId, modelId, provider } = cmd;
      const request =
        cmd.type === 'chat-probe'
          ? probeModel(provider, modelId)
          : distill(provider, modelId, cmd.body);
      void request.then(
        (value) => port.postMessage({ type: 'chat-result', requestId, value }),
        () => port.postMessage({ type: 'chat-failed', requestId }),
      );
    } else if (cmd.type === 'chat-levels')
      port.postMessage({
        type: 'chat-result',
        requestId: cmd.requestId,
        value: capabilities(),
      });
    else if (
      cmd.type === 'chat-recover' ||
      cmd.type === 'chat-compact' ||
      cmd.type === 'chat-send' ||
      cmd.type === 'chat-history' ||
      cmd.type === 'chat-manage' ||
      cmd.type === 'chat-older' ||
      cmd.type === 'chat-image' ||
      cmd.type === 'chat-tool-detail'
    ) {
      const { dir, requestId } = cmd;
      const exclusive =
        cmd.type !== 'chat-older' &&
        cmd.type !== 'chat-tool-detail' &&
        cmd.type !== 'chat-image';
      if ((exclusive && writers.has(dir)) || jobs.has(requestId)) {
        port.postMessage({ type: 'chat-failed', requestId });
        return;
      }
      const cancel = new AbortController();
      const onReady = (queue: QueueHandler) => {
        const job = jobs.get(requestId);
        if (!job || cancel.signal.aborted) return;
        job.queue = queue;
        port.postMessage({ type: 'chat-ready', requestId });
      };
      if (exclusive) writers.add(dir);
      const progress = (frame: ChatProgress) =>
        port.postMessage({ type: 'chat-progress', requestId, ...frame });
      const activity = new RunActivity((sequence, toolWaitMs) => {
        if (!cancel.signal.aborted)
          port.postMessage({
            type: 'chat-activity',
            requestId,
            sequence,
            toolWaitMs,
          });
      });
      const execute = () => {
        if (cmd.type === 'chat-older')
          return readOlder(dir, cmd.maxEntryId, cmd.agentId);
        if (cmd.type === 'chat-image')
          return readImage(dir, cmd.ref, cmd.agentId);
        if (cmd.type === 'chat-tool-detail')
          return readToolDetail(dir, cmd.request, cmd.agentId);
        if (cmd.type === 'chat-manage') return manageAgent(dir, cmd.change);
        if (cmd.type === 'chat-history') return readChat(dir);
        if (cmd.type === 'chat-compact')
          return compactChat(dir, cmd.choice, cmd.provider, cancel.signal);
        if (cmd.type === 'chat-recover')
          return recoverChat(
            dir,
            cmd.recoveryId,
            cmd.action,
            cancel.signal,
            cmd.project,
            cmd.provider,
            progress,
            onReady,
            activity,
            notes.forRun(requestId),
            environments,
          );
        return sendChat(
          dir,
          cmd.input,
          cancel.signal,
          progress,
          cmd.existing,
          cmd.project,
          onReady,
          activity,
          notes.forRun(requestId),
          environments,
        );
      };
      const run = async () => {
        try {
          const value = await execute();
          if (
            'state' in value &&
            value.state === 'aborted' &&
            cancel.signal.aborted
          )
            value.stopReason = stopRequest.safeParse(cancel.signal.reason).data;
          port.postMessage({ type: 'chat-result', requestId, value });
        } catch (error) {
          port.postMessage({
            type: 'chat-failed',
            requestId,
            ...(cmd.type === 'chat-history' && { reason: 'storage' }),
            ...(error instanceof SkillFailure && { reason: error.code }),
          });
        } finally {
          if (exclusive) writers.delete(dir);
          jobs.delete(requestId);
        }
      };
      jobs.set(requestId, { cancel, done: run() });
    } else oauth.receive(cmd);
  });
  port.postMessage({ type: 'ready' });
}
start().catch(() => {
  console.error('Agent 离线自检失败');
  process.exit(1);
});
