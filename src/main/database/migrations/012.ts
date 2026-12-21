// 项目身份是机器与规范路径；旧主工作区的 local 是工作区角色，不代表连接协议。
export const machines = `
CREATE TABLE machines(
 id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, host TEXT, username TEXT, port INTEGER,
 revision INTEGER NOT NULL DEFAULT 1, home TEXT, platform TEXT,
 CHECK(id='local' OR (host IS NOT NULL AND home IS NOT NULL AND platform IN ('posix','windows')))
) STRICT;
INSERT INTO machines(id,name) VALUES('local','本机');
CREATE TABLE machine_projects(
 id TEXT PRIMARY KEY,path TEXT NOT NULL,name TEXT NOT NULL,position INTEGER NOT NULL DEFAULT 0,
 accessed INTEGER NOT NULL,status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','archived')),
 machineId TEXT NOT NULL DEFAULT 'local' REFERENCES machines(id), mcp TEXT,
 UNIQUE(machineId,path)
) STRICT;
INSERT INTO machine_projects(id,path,name,position,accessed,status) SELECT id,path,name,position,accessed,status FROM projects;
DROP TABLE projects;
ALTER TABLE machine_projects RENAME TO projects;
CREATE TRIGGER project_workspace AFTER INSERT ON projects BEGIN
  INSERT INTO workspaces VALUES(new.id,new.id,'local',new.path,NULL);
END;`;
