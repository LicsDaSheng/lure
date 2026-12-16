import { createModels } from '@earendil-works/pi-ai/models';
import { openaiCodexProvider } from '@earendil-works/pi-ai/providers/openai-codex';
import type { WorkerCommand, WorkerReply } from '../shared/ipc';
import { oauthCredential } from '../shared/models';

type CodexCommand = Extract<WorkerCommand, { type: `codex-${string}` }>;
type Task = {
  controller: AbortController;
  answer?: (value: string) => void;
  done?: Promise<void>;
};

export function codex(send: (reply: WorkerReply) => void) {
  const tasks = new Map<string, Task>();
  let loginId: string | undefined;
  function receive(cmd: CodexCommand) {
    const { requestId } = cmd;
    if (cmd.type === 'codex-cancel') {
      tasks.get(requestId)?.controller.abort();
      return;
    }
    if (cmd.type === 'codex-manual') {
      tasks.get(requestId)?.answer?.(cmd.value);
      return;
    }
    if (cmd.type === 'codex-list') {
      try {
        const value = openaiCodexProvider()
          .getModels()
          .map((m) => ({ id: m.id, name: m.name }));
        send({ type: 'codex-result', requestId, value });
      } catch {
        send({ type: 'codex-failed', requestId, reason: 'unavailable' });
      }
      return;
    }
    const previous =
      cmd.type === 'codex-login' && loginId ? tasks.get(loginId) : undefined;
    if (
      tasks.has(requestId) ||
      (previous && !previous.controller.signal.aborted)
    ) {
      send({ type: 'codex-failed', requestId, reason: 'unavailable' });
      return;
    }
    const task: Task = { controller: new AbortController() };
    const { signal } = task.controller;
    tasks.set(requestId, task);
    if (cmd.type === 'codex-login') loginId = requestId;
    const run = async () => {
      try {
        if (previous?.done) await previous.done;
        signal.throwIfAborted();
        const provider = openaiCodexProvider();
        let value: unknown;
        if (cmd.type === 'codex-renew') {
          if (!provider.auth.oauth) throw Error();
          value = {
            ...(await provider.auth.oauth.refresh(cmd.credential, signal)),
            type: 'oauth',
          };
        } else {
          const models = createModels();
          models.setProvider(provider);
          value = await models.login(
            provider.id,
            'oauth',
            {
              signal,
              notify: (event) => {
                if (event.type === 'auth_url')
                  send({ type: 'codex-browser', requestId, url: event.url });
              },
              prompt: async (prompt) => {
                if (
                  prompt.type === 'select' &&
                  prompt.options.some((option) => option.id === 'browser')
                )
                  return 'browser';
                if (prompt.type !== 'manual_code') throw Error();
                const wait = prompt.signal
                  ? AbortSignal.any([signal, prompt.signal])
                  : signal;
                wait.throwIfAborted();
                return new Promise<string>((resolve, reject) => {
                  const clear = () => {
                    task.answer = undefined;
                    wait.removeEventListener('abort', abort);
                  };
                  const abort = () => {
                    clear();
                    reject(wait.reason);
                  };
                  wait.addEventListener('abort', abort, { once: true });
                  task.answer = (text) => {
                    clear();
                    resolve(text);
                  };
                  send({ type: 'codex-prompt', requestId });
                });
              },
            },
            { agentName: 'Lure' },
          );
        }
        if (!signal.aborted)
          send({
            type: 'codex-result',
            requestId,
            value: oauthCredential.parse(value),
          });
      } catch (error) {
        // 不把 SDK 可能包含服务端响应和令牌的原始错误发出进程。
        const denied =
          cmd.type === 'codex-renew' &&
          error instanceof Error &&
          /\b(?:invalid_grant|invalid_refresh_token|refresh_token_reused|refresh_token_expired)\b/.test(
            error.message,
          );
        if (!signal.aborted)
          send({
            type: 'codex-failed',
            requestId,
            reason: denied ? 'auth' : 'unavailable',
          });
      } finally {
        tasks.delete(requestId);
        if (loginId === requestId) loginId = undefined;
        // 取消后通知 Main 释放本次授权占用，避免重试与旧回调监听重叠。
        if (signal.aborted)
          send({ type: 'codex-failed', requestId, reason: 'unavailable' });
      }
    };
    task.done = run();
  }
  return {
    receive,
    close: () => {
      for (const task of tasks.values()) task.controller.abort();
    },
  };
}
