import { contextBridge, ipcRenderer, webUtils } from 'electron';
import { chatSnapshot, sessionList, thinkingCatalog } from '../shared/chat';
import {
  channel,
  fileEvents,
  libraryEvents,
  modelEvents,
  versionArgument,
} from '../shared/constants';
import { conversationChannel, portLink } from '../shared/conversation-rpc';
import { environmentResult } from '../shared/environment';
import { subscribe } from '../shared/events';
import { fileContent, fileListing } from '../shared/files';
import {
  type Bridge,
  command,
  health,
  preferences,
  response,
} from '../shared/ipc';
import { candidate, libraryPage } from '../shared/library';
import {
  discoveryResult,
  modelSnapshot,
  modelUsage,
  probeResult,
  providerId,
  refreshState,
} from '../shared/models';
import {
  gitStatus,
  projectList,
  projectSelection,
  workspaceOptions,
} from '../shared/projects';
import { proxySettings, proxyTestResult } from '../shared/proxy';
import { conversationClient } from './conversation-rpc';

async function invoke(op: string, params?: unknown) {
  const requestId = crypto.randomUUID();
  const input = command.parse({
    op,
    requestId,
    ...(params === undefined ? {} : { params }),
  });
  const reply = response.parse(await ipcRenderer.invoke(channel, input));
  if (reply.requestId !== requestId) throw Error('invalid');
  if (!reply.ok) throw Error(reply.error);
  return reply.value;
}
const client = conversationClient((lost) => {
  const { port1, port2 } = new MessageChannel();
  ipcRenderer.postMessage(conversationChannel, null, [port2]);
  return portLink(
    port1,
    (receive, close) => {
      port1.onmessage = (event) => receive(event.data);
      port1.onmessageerror = close;
      port1.addEventListener('close', close);
    },
    lost,
  );
});
export const closeConversationClient = client.close;
if (typeof window !== 'undefined')
  window.addEventListener('pagehide', () => void closeConversationClient(), {
    once: true,
  });
const api: Bridge = {
  files: {
    pathForFile: (file) => webUtils.getPathForFile(file),
    list: async (scope, path) =>
      fileListing.parse(
        await invoke('files.run', { ...scope, action: 'list', path }),
      ),
    search: async (scope, query) =>
      fileListing.parse(
        await invoke('files.run', { ...scope, action: 'search', query }),
      ),
    read: async (scope, path) =>
      fileContent.parse(
        await invoke('files.run', { ...scope, action: 'read', path }),
      ),
    watch(scope, refresh, failed) {
      const token = crypto.randomUUID();
      let active = true;
      const listener = (_: unknown, value: unknown) => {
        if (active && value === token) refresh();
      };
      ipcRenderer.on(fileEvents, listener);
      void invoke('files.run', { ...scope, action: 'watch', token }).catch(
        () => {
          if (active) failed();
        },
      );
      return () => {
        active = false;
        ipcRenderer.removeListener(fileEvents, listener);
        void invoke('files.run', { action: 'stop', token }).catch(() => {});
      };
    },
  },
  environment: async (params) =>
    environmentResult.parse(await invoke('environment.run', params)),
  library: {
    subscribe(fn) {
      const listener = () => fn();
      ipcRenderer.on(libraryEvents, listener);
      return () => ipcRenderer.removeListener(libraryEvents, listener);
    },
    distill: async (params) =>
      candidate.parse(await invoke('library.distill', params)),
    run: async (params) =>
      libraryPage.parse(await invoke('library.run', params)),
  },
  system: {
    version: process.argv
      .findLast((arg) => arg.startsWith(versionArgument))
      ?.slice(versionArgument.length),
    health: async () => health.parse(await invoke('system.health')),
  },
  proxy: {
    get: async () => proxySettings.parse(await invoke('proxy.get')),
    update: async (params) =>
      proxySettings.parse(await invoke('proxy.update', params)),
    test: async (params) =>
      proxyTestResult.parse(await invoke('proxy.test', params)).connected,
  },
  settings: {
    get: async () => preferences.parse(await invoke('settings.get')),
    update: async (params) =>
      preferences.parse(await invoke('settings.update', params)),
  },
  chat: {
    list: async () => sessionList.parse(await invoke('chat.list')),
    ...client.reads,
    manage: async (projectId, sessionId, change) =>
      chatSnapshot.parse(
        await invoke('chat.manage', { projectId, sessionId, change }),
      ),
    recover: async (input) =>
      chatSnapshot.parse(await invoke('chat.recover', input)),
    compact: async (input) =>
      chatSnapshot.parse(await invoke('chat.compact', input)),
    send: async (input) => chatSnapshot.parse(await invoke('chat.send', input)),
    queue: async (input) => {
      await invoke('chat.queue', input);
    },
    stop: async (projectId, runId, sessionId) => {
      await invoke('chat.stop', { projectId, runId, sessionId });
    },
    levels: async () => thinkingCatalog.parse(await invoke('chat.levels')),
  },
  projects: {
    list: async (status = 'active') =>
      projectList.parse(await invoke('projects.list', { status })).projects,
    setStatus: async (projectId, status) => {
      await invoke('projects.setStatus', { projectId, status });
    },
    open: async () =>
      projectSelection.parse(await invoke('projects.open')).project,
    gitStatus: async (projectId, sessionId) =>
      gitStatus.parse(
        await invoke('projects.gitStatus', { projectId, sessionId }),
      ),
    workspaces: async (projectId) =>
      workspaceOptions.parse(
        await invoke('projects.workspaces', { projectId }),
      ),
  },
  models: {
    get: async () => modelSnapshot.parse(await invoke('models.get')),
    usage: async (id) => modelUsage.parse(await invoke('models.usage', { id })),
    discover: async (params) =>
      discoveryResult.parse(await invoke('models.discover', params)),
    probe: async (id, modelId) =>
      probeResult.parse(await invoke('models.probe', { id, modelId })),
    save: async (params) =>
      providerId.parse(await invoke('models.save', params)),
    test: async (params) =>
      refreshState.parse(await invoke('models.test', params)),
    refresh: async (id) => {
      await invoke('models.refresh', { id });
    },
    enable: async (id, enabled) => {
      await invoke('models.enable', { id, enabled });
    },
    enableModel: async (id, modelId, enabled) => {
      await invoke('models.enableModel', { id, modelId, enabled });
    },
    enableModels: async (id, modelIds, enabled) => {
      await invoke('models.enableModels', { id, modelIds, enabled });
    },
    setManualModels: async (id, modelIds) => {
      await invoke('models.setManualModels', { id, modelIds });
    },
    setModelVision: async (id, modelId, vision) => {
      await invoke('models.setModelVision', { id, modelId, vision });
    },
    disconnect: async (id, remove) => {
      await invoke('models.disconnect', { id, remove });
    },
    login: async () => {
      await invoke('models.login');
    },
    cancelLogin: async () => {
      await invoke('models.cancelLogin');
    },
    submitCallback: async (value) => {
      await invoke('models.submitCallback', { value });
    },
    subscribe: (fn) => {
      const listener = () => fn();
      ipcRenderer.on(modelEvents, listener);
      return () => ipcRenderer.removeListener(modelEvents, listener);
    },
  },
  agent: { subscribe: (fn) => subscribe(ipcRenderer, fn) },
};
contextBridge.exposeInMainWorld('lure', api);
