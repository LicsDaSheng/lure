import type { DatabaseSync } from 'node:sqlite';
import type { ChatSnapshot } from '../../shared/chat';
import { type Machine, mcpProgram, sshMachine } from '../../shared/environment';
import { type Preferences, preferences } from '../../shared/ipc';

import {
  type ProjectStatus,
  project,
  projectList,
  type Workspace,
  workspace,
} from '../../shared/projects';
import { type ProxySettings, proxySettings } from '../../shared/proxy';
import {
  type SkillPatch,
  type SkillSettings,
  skillPatch,
  skillPolicy,
} from '../../shared/skills';
import { transaction } from '../database';

class Repository {
  constructor(protected db: DatabaseSync) {}
}
export class Settings extends Repository {
  get() {
    const row = this.db
      .prepare(
        'SELECT theme,transcriptDetail,agentKnowledge FROM settings WHERE id=1',
      )
      .get();
    if (!row) throw Error('缺少设置');
    return preferences.parse({
      ...row,
      agentKnowledge: row.agentKnowledge === 1,
    });
  }
  proxy(): ProxySettings {
    const row = this.db
      .prepare(
        `SELECT proxy_enabled,coalesce(http_proxy,'') AS httpProxy,coalesce(https_proxy,'') AS httpsProxy,no_proxy AS noProxy FROM settings WHERE id=1`,
      )
      .get();
    if (!row) throw Error('缺少设置');
    const { proxy_enabled, ...fields } = row;
    return proxySettings.parse({ ...fields, enabled: proxy_enabled === 1 });
  }
  setProxy(config: ProxySettings) {
    const { enabled, httpProxy, httpsProxy, noProxy } =
      proxySettings.parse(config);
    const result = this.db
      .prepare(
        'UPDATE settings SET proxy_enabled=?,http_proxy=?,https_proxy=?,no_proxy=? WHERE id=1',
      )
      .run(+enabled, httpProxy || null, httpsProxy || null, noProxy);
    if (!result.changes) throw Error('设置写入失败');
  }
  update(value: Partial<Preferences>) {
    this.db
      .prepare(
        'UPDATE settings SET theme=coalesce(?,theme),transcriptDetail=coalesce(?,transcriptDetail),agentKnowledge=coalesce(?,agentKnowledge) WHERE id=1',
      )
      .run(
        value.theme ?? null,
        value.transcriptDetail ?? null,
        value.agentKnowledge === undefined ? null : +value.agentKnowledge,
      );
    return this.get();
  }
}
export class Machines extends Repository {
  list() {
    return this.db
      .prepare(
        "SELECT id,name,host,username,port,revision,home,platform FROM machines WHERE id<>'local' ORDER BY name",
      )
      .all()
      .map(({ username, port, ...row }) =>
        sshMachine.parse({
          ...row,
          ...(username ? { user: username } : {}),
          ...(port ? { port } : {}),
        }),
      );
  }
  get(id: string) {
    const machine = this.list().find((m) => m.id === id);
    if (!machine) throw Error('机器不存在');
    return machine;
  }
  add(input: Machine) {
    const m = sshMachine.parse(input);
    this.db
      .prepare(
        'INSERT INTO machines(id,name,host,username,port,revision,home,platform) VALUES(?,?,?,?,?,?,?,?)',
      )
      .run(
        m.id,
        m.name,
        m.host,
        m.user ?? null,
        m.port ?? null,
        m.revision,
        m.home,
        m.platform,
      );
  }
  remove(id: string) {
    if (
      !this.db
        .prepare("DELETE FROM machines WHERE id=? AND id<>'local'")
        .run(id).changes
    )
      throw Error('机器不存在');
  }
}
export class Projects extends Repository {
  // json_patch 的 null 表示删除覆盖，而不是把当前默认值复制到项目。
  skills(projectId?: string, change?: SkillPatch): SkillSettings {
    if (change) {
      const patch = skillPatch.parse(change);
      if (projectId) {
        this.db
          .prepare(
            "UPDATE projects SET skillOverrides=json_patch(skillOverrides, ?) WHERE id=? AND status='active'",
          )
          .run(JSON.stringify(patch), projectId);
      } else {
        if (Object.values(patch).includes(null))
          throw Error('全局设置不能继承');
        this.db
          .prepare(
            'UPDATE settings SET skillPolicy=json_patch(skillPolicy, ?) WHERE id=1',
          )
          .run(JSON.stringify(patch));
      }
    }
    const raw = this.db
      .prepare('SELECT skillPolicy FROM settings WHERE id=1')
      .get()?.skillPolicy;
    if (typeof raw !== 'string') throw Error('缺少技能设置');
    const global = skillPolicy.parse(JSON.parse(raw));
    if (!projectId) return { global, overrides: {}, effective: global };
    const local = this.db
      .prepare(
        "SELECT skillOverrides FROM projects WHERE id=? AND status='active'",
      )
      .get(projectId)?.skillOverrides;
    if (typeof local !== 'string') throw Error('项目不可用');
    const overrides = skillPolicy.partial().parse(JSON.parse(local));
    return { global, overrides, effective: { ...global, ...overrides } };
  }
  machine(projectId: string) {
    const id = this.db
      .prepare('SELECT machineId FROM projects WHERE id=?')
      .get(projectId)?.machineId;
    if (typeof id !== 'string') throw Error('项目不存在');
    return id === 'local' ? undefined : new Machines(this.db).get(id);
  }
  program(id: string) {
    const raw = this.db
      .prepare('SELECT mcp FROM projects WHERE id=?')
      .get(id)?.mcp;
    return typeof raw === 'string'
      ? mcpProgram.parse(JSON.parse(raw))
      : undefined;
  }
  configure(id: string, argv: string[] | null) {
    this.db
      .prepare('UPDATE projects SET mcp=? WHERE id=?')
      .run(argv ? JSON.stringify(mcpProgram.parse(argv)) : null, id);
  }
  add(id: string, path: string, name: string, machineId?: string) {
    const result = machineId
      ? this.db
          .prepare(
            `INSERT INTO projects(id,path,name,accessed,machineId) VALUES(?,?,?,?,?) ON CONFLICT(machineId,path) DO UPDATE SET accessed=excluded.accessed,status='active' RETURNING id,path,name`,
          )
          .get(id, path, name, Date.now(), machineId)
      : this.db
          .prepare(
            `INSERT INTO projects(id,path,name,accessed) VALUES(?,?,?,?) ON CONFLICT DO UPDATE SET accessed=excluded.accessed,status='active' WHERE projects.path=excluded.path RETURNING id,path,name`,
          )
          .get(id, path, name, Date.now());
    if (!machineId) return project.parse(result);
    return project.parse({
      ...result,
      machine: {
        id: machineId,
        name: new Machines(this.db).get(machineId).name,
      },
    });
  }
  setStatus(id: string, status: ProjectStatus) {
    return (
      this.db.prepare('UPDATE projects SET status=? WHERE id=?').run(status, id)
        .changes > 0
    );
  }
  list(status: ProjectStatus = 'active') {
    const projects = this.db
      .prepare(
        `SELECT p.id,p.path,p.name,p.machineId,m.name AS machineName FROM projects p JOIN machines m ON m.id=p.machineId WHERE p.status=? ORDER BY p.position,p.accessed DESC,p.id`,
      )
      .all(status)
      .map(({ machineId, machineName, ...row }) =>
        machineId === 'local'
          ? row
          : { ...row, machine: { id: machineId, name: machineName } },
      );
    return projectList.parse({ projects }).projects;
  }
}
export class Sessions extends Repository {
  workspace(projectId: string, id: string) {
    return workspace.parse(
      this.db
        .prepare(
          'SELECT id,kind,path,branch FROM workspaces WHERE projectId=? AND id=?',
        )
        .get(projectId, id),
    );
  }
  worktrees(projectId: string) {
    return this.db
      .prepare(
        "SELECT id,kind,path,branch FROM workspaces WHERE projectId=? AND kind='worktree' ORDER BY rowid DESC",
      )
      .all(projectId);
  }
  create(
    id: string,
    project: string,
    title: string,
    workspaceId = project,
    created?: Workspace,
  ) {
    transaction(this.db, () => {
      if (created)
        this.db
          .prepare(
            'INSERT INTO workspaces(id,projectId,kind,path,branch) VALUES(?,?,?,?,?)',
          )
          .run(created.id, project, created.kind, created.path, created.branch);
      this.db
        .prepare(
          "INSERT INTO sessions(id,projectId,title,location,status,updated,workspaceId) VALUES(?,?,?,?,'creating',?,?)",
        )
        .run(id, project, title, `sessions/${id}`, Date.now(), workspaceId);
    });
  }
  cancelCreation(id: string) {
    this.db
      .prepare("DELETE FROM sessions WHERE id=? AND status='creating'")
      .run(id);
  }
  setStopReason(id: string, reason: ChatSnapshot['stopReason']) {
    this.db
      .prepare('UPDATE sessions SET stopReason=? WHERE id=?')
      .run(reason ?? null, id);
  }
  mark(id: string, status: 'ready' | 'failed') {
    this.db
      .prepare('UPDATE sessions SET status=?,updated=? WHERE id=?')
      .run(status, Date.now(), id);
  }
  // 核对索引不改变最近使用顺序。
  reconcile(id: string, status: 'ready' | 'failed') {
    this.db.prepare('UPDATE sessions SET status=? WHERE id=?').run(status, id);
  }
  summaries() {
    return this.db
      .prepare(
        `SELECT s.id,s.projectId,s.title,s.updated,s.workspaceId,w.path AS worktreePath,
                CASE WHEN s.status='failed' THEN 'failed' END AS activity FROM sessions s
         LEFT JOIN workspaces w ON w.id=s.workspaceId AND w.kind='worktree'
         JOIN projects p ON p.id=s.projectId WHERE p.status='active'
         ORDER BY s.updated DESC,s.rowid DESC`,
      )
      .all()
      .map(
        ({
          id,
          projectId,
          title,
          updated,
          workspaceId,
          worktreePath,
          activity,
        }) => ({
          id,
          projectId,
          title,
          updated,
          ...(workspaceId !== projectId && { workspaceId }),
          ...(worktreePath && { worktreePath }),
          ...(activity && { activity }),
        }),
      );
  }
  get(project: string, id?: string) {
    return id === undefined
      ? this.db
          .prepare(
            'SELECT * FROM sessions WHERE projectId=? ORDER BY updated DESC,rowid DESC LIMIT 1',
          )
          .get(project)
      : this.db
          .prepare('SELECT * FROM sessions WHERE projectId=? AND id=?')
          .get(project, id);
  }
  list(project: string) {
    return this.db
      .prepare('SELECT * FROM sessions WHERE projectId=? ORDER BY updated DESC')
      .all(project);
  }
}
