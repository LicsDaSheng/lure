import { contextBridge, ipcRenderer } from 'electron';
import { channel } from '../shared/constants';
import { subscribe } from '../shared/events';
import {
  type Bridge,
  command,
  health,
  preferences,
  response,
} from '../shared/ipc';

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
  agent: { subscribe: (fn) => subscribe(ipcRenderer, fn) },
};
contextBridge.exposeInMainWorld('lure', api);
