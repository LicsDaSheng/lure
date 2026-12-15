import type { Command } from '../../shared/ipc';
import type { Settings } from '../repositories';
import type { Host } from '../runtime/host';
export function service(settings: Settings, host: Host) {
  return async (cmd: Command) => {
    switch (cmd.op) {
      case 'settings.get':
        return settings.get();
      case 'settings.update':
        return settings.update(cmd.params);
      case 'system.health':
        await host.health();
        return { main: true, agent: true };
    }
  };
}
