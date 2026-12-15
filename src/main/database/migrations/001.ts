export const initial = `
CREATE TABLE projects(id TEXT PRIMARY KEY,path TEXT NOT NULL UNIQUE,name TEXT NOT NULL, position INTEGER NOT NULL DEFAULT 0, accessed INTEGER NOT NULL) STRICT;
CREATE TABLE sessions(id TEXT PRIMARY KEY,projectId TEXT NOT NULL REFERENCES projects(id),title TEXT NOT NULL,location TEXT NOT NULL UNIQUE,status TEXT NOT NULL CHECK(status IN ('creating','ready','failed')),updated INTEGER NOT NULL) STRICT;
CREATE INDEX sessions_by_project ON sessions(projectId,updated DESC);
CREATE TABLE settings(id INTEGER PRIMARY KEY CHECK(id=1),theme TEXT NOT NULL CHECK(theme IN ('light','dark')),version INTEGER NOT NULL) STRICT;
INSERT INTO settings VALUES(1,'light',1);`;
