import { Network } from 'lucide-react';
import { useEffect, useState } from 'react';
import { type ProxySettings, proxySettings } from '../../../shared/proxy';

const fields = [
  { name: 'httpProxy', label: 'HTTP 代理', example: 'http://127.0.0.1:7890' },
  { name: 'httpsProxy', label: 'HTTPS 代理', example: 'http://127.0.0.1:7890' },
  {
    name: 'noProxy',
    label: '不使用代理的地址',
    example: 'localhost,127.0.0.1,::1',
  },
] as const;

export function NetworkProxy() {
  const [draft, setDraft] = useState<ProxySettings>();
  const [saved, setSaved] = useState<ProxySettings>();
  const [busy, setBusy] = useState<'test' | 'save'>();
  const [notice, setNotice] = useState<{ error: boolean; text: string }>();
  useEffect(() => {
    let active = true;
    window.lure.proxy
      .get()
      .then((value) => {
        if (active) {
          setDraft(value);
          setSaved(value);
        }
      })
      .catch(() => {
        if (active)
          setNotice({
            error: true,
            text: '无法读取代理设置，请重新打开通用设置。',
          });
      });
    return () => {
      active = false;
    };
  }, []);
  function edit(change: Partial<ProxySettings>) {
    if (!draft || busy) return;
    setDraft({ ...draft, ...change });
    setNotice(undefined);
  }
  async function apply(action: 'save' | 'test') {
    if (!draft || busy) return;
    const parsed = proxySettings.safeParse(
      !draft.enabled && saved ? { ...saved, enabled: false } : draft,
    );
    if (!parsed.success) {
      setNotice({
        error: true,
        text:
          !draft.httpProxy.trim() && !draft.httpsProxy.trim() && draft.enabled
            ? '请至少填写一个代理地址。'
            : '请检查代理地址及绕过列表。仅支持不含账号、密码和路径的 HTTP 或 HTTPS 地址。',
      });
      return;
    }
    setBusy(action);
    setNotice(undefined);
    try {
      if (action === 'test') {
        const connected = await window.lure.proxy.test(parsed.data);
        setNotice({
          error: !connected,
          text: connected
            ? '代理已建立到 auth.openai.com:443 的隧道。'
            : '代理连接失败，请检查地址、端口和代理规则。',
        });
      } else {
        const value = await window.lure.proxy.update(parsed.data);
        setDraft(value);
        setSaved(value);
        setNotice({ error: false, text: '代理设置已保存。' });
      }
    } catch (error) {
      setNotice({
        error: true,
        text:
          error instanceof Error && error.message === 'busy'
            ? '正在更新代理，请稍后再试。'
            : action === 'test'
              ? '代理连接失败，请检查网络。'
              : '代理设置未保存，请检查 Agent 连接和数据目录权限。',
      });
    } finally {
      setBusy(undefined);
    }
  }
  return (
    <form
      className="proxy-settings"
      onSubmit={(event) => {
        event.preventDefault();
        void apply('save');
      }}
    >
      <div className="row">
        <Network aria-hidden="true" />
        <div className="grow">
          <h3>网络代理</h3>
          <p>用于模型列表、对话和 Codex 令牌请求，不改变系统浏览器设置。</p>
        </div>
        <label className="proxy-toggle">
          <input
            type="checkbox"
            checked={draft?.enabled ?? false}
            disabled={!draft || !!busy}
            onChange={(event) => edit({ enabled: event.target.checked })}
          />
          启用网络代理
        </label>
      </div>
      {draft && (
        <div className="model-form proxy-fields">
          {draft.enabled && (
            <>
              <p>
                只填一个地址时，HTTP 和 HTTPS 请求共用该代理。暂不支持 SOCKS5
                或带密码的代理。
              </p>
              {fields.map((field) => (
                <label key={field.name}>
                  {field.label}
                  <input
                    type="text"
                    autoComplete="off"
                    spellCheck={false}
                    placeholder={field.example}
                    disabled={!!busy}
                    maxLength={field.name === 'noProxy' ? 4096 : 2048}
                    value={draft[field.name]}
                    onChange={(event) =>
                      edit({ [field.name]: event.target.value })
                    }
                  />
                </label>
              ))}
              <p>
                绕过地址用逗号分隔。测试只检查 HTTPS 代理到 auth.openai.com:443
                的隧道，不保存设置，也不发送账号凭据。
              </p>
            </>
          )}
          <div className="model-actions">
            {draft.enabled && (
              <button
                className="model-button"
                type="button"
                disabled={!!busy}
                onClick={() => void apply('test')}
              >
                {busy === 'test' ? '正在测试…' : '测试代理连接'}
              </button>
            )}
            <button
              className="model-button model-primary"
              type="submit"
              disabled={!!busy}
            >
              {busy === 'save' ? '正在保存…' : '保存代理设置'}
            </button>
          </div>
        </div>
      )}
      {notice && (
        <p
          role={notice.error ? 'alert' : 'status'}
          className="settings-message"
        >
          {notice.text}
        </p>
      )}
    </form>
  );
}
