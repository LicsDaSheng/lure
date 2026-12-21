import type { DatabaseSync } from 'node:sqlite';
import type { ChatSnapshot } from '../../shared/chat';
import { type Preferences, preferences } from '../../shared/ipc';

import {
  type ProjectStatus,
  project,
  projectList,
  type Workspace,
  workspace,
} from '../../shared/projects';
import { type ProxySettings, proxySettings } from '../../shared/proxy';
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
export class Projects extends Repository {
  add(id: string, path: string, name: string) {
    const saved = this.db
      .prepare(`INSERT INTO projects(id,path,name,accessed) VALUES(?,?,?,?)
      ON CONFLICT(path) DO UPDATE SET accessed=excluded.accessed,status='active' RETURNING id,path,name`)
      .get(id, path, name, Date.now());
    return project.parse(saved);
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
        'SELECT id,path,name FROM projects WHERE status=? ORDER BY position,accessed DESC,id',
      )
      .all(status);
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
