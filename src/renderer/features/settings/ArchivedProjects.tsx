import { ArchiveRestore } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { Project } from '../../../shared/projects';
import { ProjectIcon, projectLocation } from '../projects/ProjectIdentity';

export function ArchivedProjects() {
  const [projects, setProjects] = useState<Project[]>();
  const [attempt, retry] = useState(0);
  const [restoring, setRestoring] = useState<string>();
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    if (attempt) setError('');
    window.lure.projects
      .list('archived')
      .then((list) => {
        if (active) setProjects(list);
      })
      .catch(() => {
        if (active) setError('无法读取已归档项目。');
      });
    return () => {
      active = false;
    };
  }, [attempt]);

  async function restore(project: Project) {
    setRestoring(project.id);
    setError('');
    try {
      await window.lure.projects.setStatus(project.id, 'active');
      setProjects((list) => list?.filter((item) => item.id !== project.id));
    } catch {
      setError(`无法恢复「${project.name}」，请重试。`);
    } finally {
      setRestoring(undefined);
    }
  }

  return (
    <section className="model-panel" aria-labelledby="archived-title">
      <header className="settings-section-heading">
        <h1 id="archived-title">已归档项目</h1>
        <p>归档只隐藏工作区中的项目，不会删除本地文件或历史对话。</p>
      </header>
      {error && (
        <div className="model-actions model-wrap">
          <p role="alert">{error}</p>
          {!projects && (
            <button
              className="model-button"
              type="button"
              onClick={() => retry(attempt + 1)}
            >
              重试
            </button>
          )}
        </div>
      )}
      {!projects && !error && <p role="status">正在加载已归档项目…</p>}
      {projects?.length === 0 && <p role="status">暂无已归档项目</p>}
      {!!projects?.length && (
        <ul className="model-list">
          {projects.map((project) => (
            <li key={project.id}>
              <div className="model-wrap">
                <h3 className="model-actions">
                  <ProjectIcon project={project} size={16} />
                  {project.name}
                </h3>
                <p>{projectLocation(project)}</p>
              </div>
              <button
                className="model-button"
                type="button"
                disabled={!!restoring}
                onClick={() => void restore(project)}
              >
                <ArchiveRestore size={16} aria-hidden="true" />
                {restoring === project.id ? '恢复中…' : '恢复项目'}
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
