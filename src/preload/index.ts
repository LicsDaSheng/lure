import { contextBridge, ipcRenderer } from 'electron';
import { channel, modelEvents } from '../shared/constants';
import { subscribe } from '../shared/events';
import {
  type Bridge,
  command,
  health,
  preferences,
  response,
} from '../shared/ipc';
import { modelSnapshot, refreshState } from '../shared/models';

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
const api: Bridge = {
  system: { health: async () => health.parse(await invoke('system.health')) },
  settings: {
    get: async () => preferences.parse(await invoke('settings.get')),
    update: async (params) =>
      preferences.parse(await invoke('settings.update', params)),
  },
  models: {
    get: async () => modelSnapshot.parse(await invoke('models.get')),
    save: async (params) => {
      await invoke('models.save', params);
    },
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
