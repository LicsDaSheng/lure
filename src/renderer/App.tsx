import { CircleCheck, Cpu, RefreshCw, Settings } from 'lucide-react';
import { useEffect, useState } from 'react';
import logo from '../../assets/logo.svg';
import type { Preferences } from '../shared/ipc';
import { useModelSnapshot } from './features/models/useModelSnapshot';
import {
  SettingsPage,
  type SettingsSection,
} from './features/settings/SettingsPage';
export function App() {
  const [theme, setTheme] = useState<Preferences['theme']>();
  const [saving, save] = useState(false);
  const [failed, fail] = useState(false);
  const [status, setStatus] = useState('正在验证');
  const [attempt, retry] = useState(0);
  const models = useModelSnapshot();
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
      .then((p) => setTheme(p.theme))
      .catch(() => {
        fail(true);
        setTheme('light');
      });
  }, []);
  useEffect(() => {
    if (theme) document.documentElement.dataset.theme = theme;
  }, [theme]);
  useEffect(() => {
    let active = true;
    setStatus(attempt ? '正在重连' : '正在验证');
    const off = window.lure.agent.subscribe(() => {
      active = false;
      setStatus('连接中断');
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
  async function change(dark: boolean) {
    save(true);
    try {
      const pref = await window.lure.settings.update({
        theme: dark ? 'dark' : 'light',
      });
      setTheme(pref.theme);
      fail(false);
    } catch {
      fail(true);
    } finally {
      save(false);
    }
  }
  if (page === 'general' || page === 'models') {
    return (
      <SettingsPage
        section={page}
        select={navigate}
        leave={() => navigate('home')}
        models={models}
        theme={theme}
        saving={saving}
        failed={failed}
        change={change}
      />
    );
  }
  const ready = status === '离线验证成功';
  return (
    <main className="workspace-page">
      <div className="workspace-actions">
        <button
          className="model-button"
          type="button"
          onClick={() => navigate('general')}
        >
          <Settings size={18} aria-hidden="true" />
          设置
        </button>
      </div>
      {!page && !models.loadError ? (
        <p className="workspace-content" role="status">
          正在读取模型配置…
        </p>
      ) : (
        <section className="workspace-content w-full max-w-xl">
          <header className="flex items-center gap-4 mb-8">
            <img src={logo} alt="" width={64} />
            <div>
              <h1 className="text-3xl font-semibold">Lure</h1>
              <p>本地 Agent 工作区</p>
            </div>
          </header>
          <div className="panel">
            <div className="row">
              <Cpu />
              <div className="grow">
                <h2>Agent 运行环境</h2>
                <p role="status">{status}</p>
              </div>
              {ready ? (
                <CircleCheck aria-label="就绪" />
              ) : (
                <button
                  type="button"
                  disabled={status !== '连接中断'}
                  onClick={() => retry(attempt + 1)}
                >
                  <RefreshCw size={16} />
                  重试
                </button>
              )}
            </div>
          </div>
          <p className="mt-5 text-sm">
            自检使用本地离线模型，不会发送网络请求。
          </p>
        </section>
      )}
    </main>
  );
}
