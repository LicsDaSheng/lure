import { constants } from 'node:fs';
import { access, realpath, stat } from 'node:fs/promises';
import { basename } from 'node:path';
import type { ProjectStatus } from '../../shared/projects';
import type { Projects } from '../repositories';
import { readGitStatus } from './git-status';

export class ProjectFailure extends Error {
  constructor(readonly code: 'busy' | 'unavailable') {
    super(code);
  }
}

export class ProjectService {
  private choosing = false;
  private closed = false;
  constructor(
    private readonly repository: Projects,
    private readonly pick: () => Promise<string | null>,
  ) {}

  list(status?: ProjectStatus) {
    return this.repository.list(status);
  }

  setStatus(projectId: string, status: ProjectStatus) {
    if (this.closed || !this.repository.setStatus(projectId, status))
      throw new ProjectFailure('unavailable');
  }

  async gitStatus(projectId: string) {
    if (this.closed) throw new ProjectFailure('unavailable');
    const project = this.repository.list().find((p) => p.id === projectId);
    if (
      !project ||
      project.machine ||
      (await realpath(project.path)) !== project.path
    )
      throw new ProjectFailure('unavailable');
    return readGitStatus(project.path);
  }

  async open() {
    if (this.closed) throw new ProjectFailure('unavailable');
    if (this.choosing) throw new ProjectFailure('busy');
    this.choosing = true;
    try {
      let directory: string;
      try {
        const selected = await this.pick();
        if (!selected || this.closed) return null;
        directory = await realpath(selected);
        if (!(await stat(directory)).isDirectory())
          throw new ProjectFailure('unavailable');
        await access(
          directory,
          process.platform === 'win32'
            ? constants.R_OK
            : constants.R_OK | constants.X_OK,
        );
      } catch {
        throw new ProjectFailure('unavailable');
      }
      if (this.closed) return null;
      return this.repository.add(
        crypto.randomUUID(),
        directory,
        basename(directory) || directory,
      );
    } finally {
      this.choosing = false;
    }
  }

  close() {
    this.closed = true;
  }
}
