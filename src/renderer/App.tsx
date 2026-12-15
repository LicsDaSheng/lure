import * as Switch from '@radix-ui/react-switch';
import { CircleCheck, Cpu, Moon, RefreshCw, Sun } from 'lucide-react';
import { useEffect, useState } from 'react';
import logo from '../../assets/logo.svg';
import type { Preferences } from '../shared/ipc';
export function App() {
  const [theme, setTheme] = useState<Preferences['theme']>();
  const [saving, save] = useState(false);
  const [failed, fail] = useState(false);
  const [status, setStatus] = useState('正在验证');
  const [attempt, retry] = useState(0);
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
  const dark = theme === 'dark';
  const ready = status === '离线验证成功';
  return (
    <main className="min-h-screen grid place-items-center p-6">
      <section className="w-full max-w-lg">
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
          <div className="row">
            {dark ? <Moon /> : <Sun />}
            <div className="grow">
              <h2>深色模式</h2>
              <p>{dark ? 'Dracula Dark' : 'Lavender Light'}</p>
            </div>
            <Switch.Root
              aria-label="深色模式"
              checked={dark}
              disabled={!theme || saving}
              onCheckedChange={change}
            >
              <Switch.Thumb />
            </Switch.Root>
          </div>
        </div>
        {failed && <p role="alert">偏好读写失败，请检查数据目录权限。</p>}
        <p className="mt-5 text-sm">自检使用本地离线模型，不会发送网络请求。</p>
      </section>
    </main>
  );
}
