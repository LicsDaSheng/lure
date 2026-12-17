// 每个项目的本地工作区与项目同 ID。复合外键禁止跨项目关联工作区。
export const workspaces = `
CREATE TABLE workspaces(
  id TEXT PRIMARY KEY,
  projectId TEXT NOT NULL REFERENCES projects(id),
  kind TEXT NOT NULL CHECK(kind IN ('local','worktree')),
  path TEXT NOT NULL,
  branch TEXT,
  UNIQUE(projectId,id),
  CHECK((kind='local' AND id=projectId AND branch IS NULL) OR
        (kind='worktree' AND id<>projectId AND branch IS NOT NULL))
) STRICT;
INSERT INTO workspaces SELECT id,id,'local',path,NULL FROM projects;
CREATE TRIGGER project_workspace AFTER INSERT ON projects BEGIN
  INSERT INTO workspaces VALUES(new.id,new.id,'local',new.path,NULL);
END;
CREATE TABLE workspace_sessions(
  id TEXT PRIMARY KEY, projectId TEXT NOT NULL REFERENCES projects(id),
  title TEXT NOT NULL, location TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL CHECK(status IN ('creating','ready','failed')),
  updated INTEGER NOT NULL, stopReason TEXT, workspaceId TEXT NOT NULL,
  FOREIGN KEY(projectId,workspaceId) REFERENCES workspaces(projectId,id)
) STRICT;
INSERT INTO workspace_sessions SELECT id,projectId,title,location,status,updated,stopReason,projectId FROM sessions ORDER BY rowid;
DROP TABLE sessions;
ALTER TABLE workspace_sessions RENAME TO sessions;
CREATE INDEX sessions_by_project ON sessions(projectId,updated DESC);
`;
