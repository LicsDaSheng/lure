import { useEffect, useState } from 'react';
import type { Preferences } from '../shared/ipc';
import { createChatStore } from './features/conversation/store';
import { useModelSnapshot } from './features/models/useModelSnapshot';
import { Workspace } from './features/projects/Workspace';
import {
  SettingsPage,
  type SettingsSection,
} from './features/settings/SettingsPage';
import { createTabs } from './features/workbench/tabs';
export function App() {
  const [preferences, setPreferences] = useState<Preferences>();
  const theme = preferences?.theme;
  const [saving, save] = useState(false);
  const [failed, fail] = useState(false);
  const [status, setStatus] = useState('正在验证');
  const [attempt, retry] = useState(0);
  const [selectedProject, selectProject] = useState<string>();
  const models = useModelSnapshot();
  const [chat] = useState(createChatStore);
  const [tabs] = useState(createTabs);
  useEffect(() => chat.subscribe(), [chat]);
  const [page, setPage] = useState<'home' | SettingsSection>();
  const hasProviders = models.data
    ? models.data.providers.length > 0
    : undefined;
  useEffect(() => {
    if (hasProviders !== undefined)
      setPage((current) => current ?? (hasProviders ? 'home' : 'models'));
  }, [hasProviders]);
  function navigate(next: 'home' | SettingsSection) {
    if (
      page === 'models' &&
      next !== 'models' &&
      (models.data?.login.state === 'starting' ||
        models.data?.login.state === 'browser')
    ) {
      void window.lure.models.cancelLogin().catch(() => {});
    }
    setPage(next);
  }
  useEffect(() => {
    window.lure.settings
      .get()
      .then(setPreferences)
      .catch(() => {
        fail(true);
        setPreferences({
          theme: 'light',
          transcriptDetail: 1,
          agentKnowledge: true,
        });
      });
  }, []);
  useEffect(() => {
    if (theme) document.documentElement.dataset.theme = theme;
  }, [theme]);
  useEffect(() => {
    let active = true;
    setStatus(attempt ? '正在重连' : '正在验证');
    const off = window.lure.agent.subscribe(({ type }) => {
      active = type === 'online';
      setStatus(active ? '离线验证成功' : '连接中断');
    });
    window.lure.system
      .health()
      .then(() => {
        if (active) setStatus('离线验证成功');
      })
      .catch(() => {
        if (active) setStatus('连接中断');
      });
    return () => {
      active = false;
      off();
    };
  }, [attempt]);
  async function change(patch: Partial<Preferences>) {
    save(true);
    try {
      setPreferences(await window.lure.settings.update(patch));
      fail(false);
    } catch {
      fail(true);
    } finally {
      save(false);
    }
  }
  if (page && page !== 'home') {
    return (
      <SettingsPage
        section={page}
        select={navigate}
        leave={() => navigate('home')}
        models={models}
        skills={{
          selectedProject,
          current: (projectId) => chat.store.getState().threads[projectId],
        }}
        preferences={preferences}
        saving={saving}
        failed={failed}
        change={change}
      />
    );
  }
  return (
    <Workspace
      loadingConfiguration={!page && !models.loadError}
      selected={selectedProject}
      detail={preferences?.transcriptDetail ?? 1}
      chat={chat}
      tabs={tabs}
      models={models.data}
      openModels={() => navigate('models')}
      select={selectProject}
      openSettings={() => navigate('general')}
      status={status}
      retryAgent={() => retry(attempt + 1)}
    />
  );
}
