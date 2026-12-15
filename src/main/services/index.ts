import type { Command } from '../../shared/ipc';
import { ModelFailure } from '../models/discovery';
import type { ModelService } from '../models/service';
import type { Settings } from '../repositories';
import type { Host } from '../runtime/host';
export function service(settings: Settings, host: Host, models?: ModelService) {
  return async (cmd: Command) => {
    switch (cmd.op) {
      case 'settings.get':
        return settings.get();
      case 'settings.update':
        return settings.update(cmd.params);
      case 'system.health':
        await host.health();
        return { main: true, agent: true };
      default:
        if (!models) throw new ModelFailure('unavailable');
        switch (cmd.op) {
          case 'models.get':
            return models.snapshot();
          case 'models.save':
            models.save(cmd.params);
            break;
          case 'models.test':
            return models.test(cmd.params);
          case 'models.refresh':
            void models.refresh(cmd.params.id);
            break;
          case 'models.enable':
            models.setEnabled(cmd.params.id, cmd.params.enabled);
            break;
          case 'models.enableModel':
            models.setModelEnabled(
              cmd.params.id,
              cmd.params.modelId,
              cmd.params.enabled,
            );
            break;
          case 'models.disconnect':
            models.disconnect(cmd.params.id, cmd.params.remove);
            break;
          case 'models.login':
            models.startLogin();
            break;
          case 'models.cancelLogin':
            models.cancelLogin();
            break;
          case 'models.submitCallback':
            models.submitCallback(cmd.params.value);
            break;
        }
        return null;
    }
  };
}
