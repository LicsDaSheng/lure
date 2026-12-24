import type { Command } from '../../shared/ipc';
import { ModelFailure } from '../models/discovery';
import type { ModelService } from '../models/service';
import type { Settings } from '../repositories';
import type { Library } from '../repositories/library';
import type { Host } from '../runtime/host';
import type { ChatService } from './chat';
import type { EnvironmentService } from './environment';
import type { FileService } from './files';
import { ProjectFailure, type ProjectService } from './projects';
import { ProxyFailure, type ProxyService } from './proxy';
export function service(
  settings: Settings,
  host: Host,
  models?: ModelService,
  projects?: ProjectService,
  chat?: ChatService,
  proxy?: ProxyService,
  library?: Library,
  exportMarkdown?: (text: string) => Promise<boolean>,
  files?: FileService,
  environment?: EnvironmentService,
) {
  return async (cmd: Command) => {
    switch (cmd.op) {
      case 'environment.run':
        if (!environment) throw new ProjectFailure('unavailable');
        return environment.run(cmd.params);
      case 'files.run':
        if (!files) throw new ProjectFailure('unavailable');
        return files.run(cmd.params);
      case 'library.distill': {
        const { projectId, providerId, modelId, body } = cmd.params;
        if (!models || !projects?.list().some((p) => p.id === projectId))
          throw new ProjectFailure('unavailable');
        const provider = await models.forChat(providerId, modelId);
        if (!projects.list().some((p) => p.id === projectId))
          throw new ProjectFailure('unavailable');
        return host.chat({
          type: 'chat-distill',
          requestId: crypto.randomUUID(),
          provider,
          modelId,
          body,
        });
      }
      case 'library.run': {
        if (!library) throw new ProjectFailure('unavailable');
        const page = await library.user(cmd.params, chat?.older.bind(chat));
        if (cmd.params.input.action === 'export') {
          const item = page.items[0];
          if (!item || !exportMarkdown) throw new ProjectFailure('unavailable');
          if (!(await exportMarkdown(`# ${item.title}\n\n${item.body}\n`)))
            return { items: [], total: 0 };
        }
        return page;
      }
      case 'proxy.get':
        return settings.proxy();
      case 'proxy.update':
        if (!proxy) throw new ProxyFailure('unavailable');
        return proxy.update(cmd.params);
      case 'proxy.test':
        if (!proxy) throw new ProxyFailure('unavailable');
        return proxy.test(cmd.params);
      case 'settings.get':
        return settings.get();
      case 'settings.update':
        return settings.update(cmd.params);
      case 'chat.list':
        if (!chat) throw new ModelFailure('unavailable');
        return chat.list();
      case 'chat.history':
        if (!chat) throw new ModelFailure('unavailable');
        return chat.history(
          cmd.params.projectId,
          cmd.params.sessionId,
          cmd.params.waitFor,
        );
      case 'chat.older':
        if (!chat) throw new ModelFailure('unavailable');
        return chat.older(
          cmd.params.projectId,
          cmd.params.sessionId,
          cmd.params.maxEntryId,
          cmd.params.agentId,
        );
      case 'chat.image':
        if (!chat) throw new ModelFailure('unavailable');
        return chat.image(
          cmd.params.projectId,
          cmd.params.sessionId,
          cmd.params.ref,
          cmd.params.agentId,
        );
      case 'chat.toolDetail':
        if (!chat) throw new ModelFailure('unavailable');
        return chat.toolDetail(
          cmd.params.projectId,
          cmd.params.sessionId,
          cmd.params.request,
          cmd.params.agentId,
        );
      case 'chat.manage':
        if (!chat) throw new ModelFailure('unavailable');
        return chat.manage(
          cmd.params.projectId,
          cmd.params.sessionId,
          cmd.params.change,
        );
      case 'chat.compact':
        if (!chat) throw new ModelFailure('unavailable');
        return chat.compact(cmd.params);
      case 'chat.send':
        if (!chat) throw new ModelFailure('unavailable');
        return chat.send(cmd.params);
      case 'chat.queue':
        if (!chat) throw new ModelFailure('unavailable');
        await chat.queue(cmd.params);
        return null;
      case 'chat.recover':
        if (!chat) throw new ModelFailure('unavailable');
        return chat.recover(cmd.params);
      case 'chat.stop':
        if (!chat) throw new ModelFailure('unavailable');
        chat.stop(cmd.params.projectId, cmd.params.runId, cmd.params.sessionId);
        return null;
      case 'chat.levels':
        if (!chat) throw new ModelFailure('unavailable');
        return chat.levels();
      case 'projects.list':
        if (!projects) throw new ProjectFailure('unavailable');
        return { projects: projects.list(cmd.params?.status) };
      case 'projects.setStatus':
        if (!projects) throw new ProjectFailure('unavailable');
        if (
          cmd.params.status === 'archived' &&
          chat?.isRunning(cmd.params.projectId)
        )
          throw new ProjectFailure('busy');
        projects.setStatus(cmd.params.projectId, cmd.params.status);
        return null;
      case 'projects.workspaces':
        if (!chat) throw new ProjectFailure('unavailable');
        return chat.workspaces.options(cmd.params.projectId);
      case 'projects.gitStatus':
        if (cmd.params.sessionId) {
          if (!chat) throw new ProjectFailure('unavailable');
          return chat.gitStatus(cmd.params.projectId, cmd.params.sessionId);
        }
        if (!projects) throw new ProjectFailure('unavailable');
        if (chat) return chat.workspaces.status(cmd.params.projectId);
        return projects.gitStatus(cmd.params.projectId);
      case 'projects.open':
        if (!projects) throw new ProjectFailure('unavailable');
        return { project: await projects.open() };
      case 'system.health':
        await host.health();
        return { main: true, agent: true };
      default:
        if (!models) throw new ModelFailure('unavailable');
        switch (cmd.op) {
          case 'models.get':
            return models.snapshot();
          case 'models.usage':
            return models.usage(cmd.params.id);
          case 'models.discover':
            return models.discover(cmd.params);
          case 'models.probe': {
            const { id, modelId } = cmd.params;
            const provider = await models.forChat(id, modelId);
            return host.chat({
              type: 'chat-probe',
              requestId: crypto.randomUUID(),
              provider,
              modelId,
            });
          }
          case 'models.save':
            return models.save(cmd.params);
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
          case 'models.enableModels':
            models.enableModels(
              cmd.params.id,
              cmd.params.modelIds,
              cmd.params.enabled,
            );
            break;
          case 'models.setManualModels':
            models.setManualModels(cmd.params.id, cmd.params.modelIds);
            break;
          case 'models.setModelVision':
            models.setModelVision(
              cmd.params.id,
              cmd.params.modelId,
              cmd.params.vision,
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
