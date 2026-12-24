import { posix, win32 } from 'node:path';
import type {
  EnvironmentCall,
  EnvironmentRequest,
  EnvironmentResult,
} from '../../shared/environment';
import type { Machines, Projects, Sessions } from '../repositories';
import { ProjectFailure } from './projects';
import type { WorkspaceService } from './workspaces';

export class EnvironmentService {
  constructor(
    private machines: Machines,
    private projects: Projects,
    private sessions: Sessions,
    private workspaces: WorkspaceService,
    private call: EnvironmentCall,
    private confirm: (where: string, argv: string[]) => Promise<boolean>,
    private localSkills?: { home: string; open: () => Promise<void> },
  ) {}
  async run(request: EnvironmentRequest): Promise<EnvironmentResult> {
    try {
      return await this.perform(request);
    } catch {
      throw new ProjectFailure('unavailable');
    }
  }
  private async perform(
    request: EnvironmentRequest,
  ): Promise<EnvironmentResult> {
    switch (request.action) {
      case 'list':
        return { machines: this.machines.list() };
      case 'skillSettings':
        return {
          skillSettings: this.projects.skills(request.projectId, request.patch),
        };
      case 'openSkills':
        if (!this.localSkills) throw Error('本机目录不可用');
        await this.localSkills.open();
        return {};
      case 'skills':
        if (request.projectId) break;
        if (!this.localSkills) throw Error('本机目录不可用');
        return this.call({
          action: 'skills',
          target: {
            cwd: this.localSkills.home,
            projectId: 'home',
            workspaceId: 'home',
          },
          policy: { ...this.projects.skills().global, project: false },
          refresh: request.refresh,
        });
      case 'scan':
        return this.call(request);
      case 'trust': {
        const { machine } = await this.call(request);
        if (!machine) throw Error('连接失败');
        try {
          this.machines.add(machine);
        } catch (error) {
          await this.call({ action: 'forget', machine });
          throw error;
        }
        return { machine };
      }
      case 'test':
      case 'remove':
      case 'open': {
        const machine = this.machines.get(request.machineId);
        if (request.action === 'remove') {
          this.machines.remove(machine.id);
          await this.call({ action: 'forget', machine });
          return {};
        }
        if (request.action !== 'open')
          return this.call({ action: 'test', machine });
        const { text } = await this.call({
          action: 'place',
          machine,
          folder: request.folder,
        });
        if (!text) throw Error('无法打开目录');
        const paths = machine.platform === 'windows' ? win32 : posix;
        return {
          project: this.projects.add(
            crypto.randomUUID(),
            text,
            paths.basename(text) || text,
            machine.id,
          ),
        };
      }
    }
    const { projectId } = request;
    if (!projectId) throw Error('项目不可用');
    const project = this.projects.list().find((p) => p.id === projectId);
    if (!project) throw Error('项目不可用');
    if (request.action === 'program')
      return { argv: this.projects.program(projectId) ?? null };
    if (request.action === 'mcp') {
      if (
        request.argv &&
        !(await this.confirm(
          `${project.machine?.name ?? '本机'} · ${project.path}`,
          request.argv,
        ))
      )
        return {
          cancelled: true,
          argv: this.projects.program(projectId) ?? null,
        };
      this.projects.configure(projectId, request.argv);
      return { argv: request.argv };
    }
    const { sessionId, workspaceId, projectId: _id, ...operation } = request;
    if (sessionId && workspaceId) throw Error('工作区冲突');
    const id = sessionId
      ? this.sessions.get(projectId, sessionId)?.workspaceId
      : (workspaceId ?? projectId);
    if (typeof id !== 'string') throw Error('工作区不可用');
    // 终端连接后的每一帧只验证归属，不能在击键时再次启动 Git。
    const workspace =
      'handle' in operation || operation.action === 'forwards'
        ? this.sessions.workspace(projectId, id)
        : await this.workspaces.existing(projectId, id);
    const target = {
      cwd: workspace.path,
      machine: this.projects.machine(projectId),
      projectId,
      workspaceId: id,
    };
    if (operation.action === 'skills')
      return this.call({
        ...operation,
        target,
        policy: this.projects.skills(projectId).effective,
      });
    return this.call({ ...operation, target });
  }
}
