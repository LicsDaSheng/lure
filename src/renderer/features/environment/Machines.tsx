import { Plus, Server } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import type { Machine } from '../../../shared/environment';
import type { Project } from '../../../shared/projects';
import { Panel } from './Panel';

export function Machines({
  close,
  select,
}: {
  close: () => void;
  select: (project: Project) => void;
}) {
  const [list, setList] = useState<Machine[]>();
  const [selected, setSelected] = useState<Machine>();
  const [name, setName] = useState('');
  const [host, setHost] = useState('');
  const [user, setUser] = useState('');
  const [port, setPort] = useState('');
  const [folder, setFolder] = useState('');
  const [pending, setPending] = useState<{
    token: string;
    fingerprints: string[];
  }>();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const run = window.lure.environment;
  const choose = useCallback((machine?: Machine) => {
    setPending(undefined);
    setSelected(machine);
    setFolder(machine?.home ?? '');
    setNotice('');
    setError('');
  }, []);
  useEffect(() => {
    let active = true;
    void run({ action: 'list' }).then(
      ({ machines }) => {
        if (active) {
          setList(machines ?? []);
          choose(machines?.[0]);
        }
      },
      () => {
        if (active) setError('无法读取机器列表。');
      },
    );
    return () => {
      active = false;
    };
  }, [run, choose]);
  async function perform(work: () => Promise<void>, message: string) {
    setBusy(true);
    setNotice('');
    setError('');
    try {
      await work();
    } catch {
      setError(message);
      setPending(undefined);
    } finally {
      setBusy(false);
    }
  }
  const scan = () =>
    perform(async () => {
      const { token, fingerprints } = await run({
        action: 'scan',
        name: name.trim() || host.trim(),
        host: host.trim(),
        ...(user.trim() && { user: user.trim() }),
        ...(port && { port: Number(port) }),
      });
      if (!token || !fingerprints?.length) throw Error();
      setPending({ token, fingerprints });
    }, '无法获取指纹，请检查地址、端口和 SSH 配置。');
  return (
    <Panel title="SSH 机器" close={close}>
      <fieldset disabled={busy}>
        {!!list?.length && (
          <nav className="env-actions">
            {list.map((m) => (
              <button
                type="button"
                key={m.id}
                aria-pressed={selected?.id === m.id}
                onClick={() => choose(m)}
              >
                <Server size={15} />
                {m.name}
              </button>
            ))}
            <button type="button" onClick={() => choose()}>
              <Plus size={15} />
              添加机器
            </button>
          </nav>
        )}
        {selected ? (
          <>
            <p>
              {selected.user ? `${selected.user}@` : ''}
              {selected.host}
              {selected.port ? `:${selected.port}` : ''} · 系统 SSH
            </p>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void perform(async () => {
                  const { project } = await run({
                    action: 'open',
                    machineId: selected.id,
                    folder,
                  });
                  if (!project) throw Error();
                  select(project);
                  close();
                }, '无法打开远程目录，请核对主机指纹、连接和目录权限。');
              }}
            >
              <label>
                远程目录
                <input
                  value={folder}
                  onChange={(e) => setFolder(e.target.value)}
                  required
                />
              </label>
              <div className="env-actions">
                <button
                  type="button"
                  onClick={() =>
                    void perform(async () => {
                      await run({ action: 'test', machineId: selected.id });
                      setNotice('连接正常');
                    }, '连接失败。主机指纹发生变化时不会自动接受新密钥。')
                  }
                >
                  测试连接
                </button>
                <button
                  type="button"
                  onClick={() =>
                    void perform(async () => {
                      await run({ action: 'remove', machineId: selected.id });
                      const next = list?.filter((m) => m.id !== selected.id);
                      setList(next);
                      choose(next?.[0]);
                    }, '无法移除。请确认没有项目（包括归档项目）使用这台机器。')
                  }
                >
                  移除机器
                </button>
                <button className="env-primary" type="submit">
                  添加远程项目
                </button>
              </div>
            </form>
          </>
        ) : (
          list && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (!pending) void scan();
              }}
            >
              <p>
                使用系统 SSH 配置或 SSH Agent
                登录。仅连接可信机器，连接后将自动部署 pi-env。
              </p>
              <fieldset disabled={!!pending}>
                <label>
                  主机或 SSH 别名
                  <input
                    placeholder="gpu-box"
                    required
                    value={host}
                    onChange={(e) => setHost(e.target.value)}
                  />
                </label>
                <label>
                  显示名称
                  <input
                    placeholder="默认使用主机名"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                  />
                </label>
                <div className="env-actions">
                  <label>
                    用户名
                    <input
                      value={user}
                      placeholder="使用 SSH 配置"
                      onChange={(e) => setUser(e.target.value)}
                    />
                  </label>
                  <label>
                    端口
                    <input
                      type="number"
                      min={1}
                      max={65535}
                      placeholder="默认"
                      value={port}
                      onChange={(e) => setPort(e.target.value)}
                    />
                  </label>
                </div>
              </fieldset>
              {pending ? (
                <>
                  <p>请通过可信渠道核对主机指纹，确认无误再连接。</p>
                  {pending.fingerprints.map((f) => (
                    <code key={f}>{f}</code>
                  ))}
                  <div className="env-actions">
                    <button type="button" onClick={() => setPending(undefined)}>
                      返回修改
                    </button>
                    <button
                      type="button"
                      className="env-primary"
                      onClick={() =>
                        void perform(async () => {
                          const { machine } = await run({
                            action: 'trust',
                            token: pending.token,
                          });
                          if (!machine) throw Error();
                          setList([...(list ?? []), machine]);
                          choose(machine);
                          setHost('');
                          setName('');
                          setPort('');
                          setUser('');
                        }, '连接失败，请检查名称是否重复、系统 SSH 免密登录及远程部署权限。')
                      }
                    >
                      信任并连接
                    </button>
                  </div>
                </>
              ) : (
                <button type="submit" className="env-primary">
                  检查主机指纹
                </button>
              )}
            </form>
          )
        )}
      </fieldset>
      {busy && <p role="status">正在处理…</p>}
      {notice && <p role="status">{notice}</p>}
      {error && <p role="alert">{error}</p>}
    </Panel>
  );
}
