import type { DatabaseSync } from 'node:sqlite';
import { type Preferences, preferences } from '../../shared/ipc';

class Repository {
  constructor(protected db: DatabaseSync) {}
}
export class Settings extends Repository {
  get() {
    return preferences.parse(
      this.db.prepare('SELECT theme FROM settings WHERE id=1').get(),
    );
  }
  update(value: Preferences) {
    this.db.prepare('UPDATE settings SET theme=? WHERE id=1').run(value.theme);
    return this.get();
  }
}
export class Projects extends Repository {
  add(id: string, path: string, name: string) {
    this.db
      .prepare(
        'INSERT INTO projects(id,path,name,accessed) VALUES(?,?,?,?) ON CONFLICT(path) DO UPDATE SET accessed=excluded.accessed',
      )
      .run(id, path, name, Date.now());
  }
  list() {
    return this.db
      .prepare('SELECT * FROM projects ORDER BY position,accessed DESC')
      .all();
  }
}
export class Sessions extends Repository {
  create(id: string, project: string, title: string) {
    this.db
      .prepare("INSERT INTO sessions VALUES(?,?,?,?,'creating',?)")
      .run(id, project, title, `sessions/${id}`, Date.now());
  }
  mark(id: string, status: 'ready' | 'failed') {
    this.db
      .prepare('UPDATE sessions SET status=?,updated=? WHERE id=?')
      .run(status, Date.now(), id);
  }
  list(project: string) {
    return this.db
      .prepare('SELECT * FROM sessions WHERE projectId=? ORDER BY updated DESC')
      .all(project);
  }
}
