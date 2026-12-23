import { ChevronDown } from 'lucide-react';
import { useId, useState } from 'react';
import {
  canUseProvider,
  type LoginState,
  type ModelSnapshot,
  type ProviderKind,
  parseModelEndpoint,
  type RefreshState,
  type SaveProvider,
} from '../../../shared/models';
import type { useModelSnapshot } from './useModelSnapshot';

type Provider = ModelSnapshot['providers'][number];
type Editor = { kind: ProviderKind; provider?: Provider };
const options: { kind: ProviderKind; title: string; description: string }[] = [
  {
    kind: 'openai_codex',
    title: 'OpenAI Codex',
    description: '使用 ChatGPT 账号授权，无需 API Key。',
  },
  {
    kind: 'deepseek',
    title: 'DeepSeek',
    description: '使用 API Key 连接 DeepSeek 官方接口。',
  },
  {
    kind: 'openai_compatible',
    title: 'OpenAI 兼容模式',
    description: '输入网关地址和模型 ID。仅在网关需要认证时填写 API Key。',
  },
];
const refreshText: Record<RefreshState, string> = {
  idle: '尚未刷新',
  refreshing: '正在刷新…',
  ready: '目录已同步',
  manual: '网关不提供模型目录，使用手动模型',
  auth: '目录请求未通过认证，请检查凭据',
  unavailable: '无法刷新目录，保留上次结果',
  storage: '无法读取凭据或保存目录',
};
const loginText: Partial<Record<LoginState, string>> = {
  starting: '正在准备授权…',
  browser: '请在系统浏览器中完成授权。',
  saving: '正在安全保存凭据…',
  connected: '授权已保存。请在下方查看模型同步状态。',
  cancelled: '已取消授权。',
  failed: '无法完成授权，请检查网络后重试。',
  timeout: '授权已超时，请重试。',
  storage: '无法安全保存凭据，请检查系统钥匙串或密钥存储。',
};
const credentialText: Record<Provider['credential'], string> = {
  missing: '未连接',
  none: '无密钥连接',
  saved: '凭据已保存',
  expired: '凭据已过期，等待续期或重新授权',
  unavailable: '无法读取凭据',
  reauth: '授权已失效，请重新连接',
};
function message(error: unknown) {
  if (error instanceof Error) {
    if (error.message === 'invalid') return '请检查配置内容后重试。';
    if (error.message === 'busy') return '操作正在进行，请稍候。';
    if (error.message === 'storage')
      return '无法读取或安全保存凭据，请检查系统密钥存储。';
  }
  return '操作失败，请稍后重试。';
}

function ApiForm({ editor, onSaved }: { editor: Editor; onSaved: () => void }) {
  const field = useId();
  const old = editor.provider;
  const compat = editor.kind === 'openai_compatible';
  const [name, setName] = useState(old?.name ?? '');
  const [url, setUrl] = useState(old?.baseUrl ?? '');
  const endpoint = compat ? parseModelEndpoint(url) : undefined;
  const [allowRemoteHttp, setAllowRemoteHttp] = useState(false);
  const [key, setKey] = useState('');
  const [withoutKey, setWithoutKey] = useState(false);
  const [models, setModels] = useState(
    old?.models
      .filter((m) => m.manual)
      .map((m) => m.id)
      .join('\n') ?? '',
  );
  const [busy, setBusy] = useState<'test' | 'save'>();
  const [notice, setNotice] = useState<{ text: string; error?: boolean }>();
  function changeUrl(value: string) {
    if (endpoint && endpoint.baseUrl !== parseModelEndpoint(value)?.baseUrl)
      setKey('');
    setUrl(value);
    setWithoutKey(false);
    setAllowRemoteHttp(false);
    setNotice(undefined);
  }
  async function act(type: 'test' | 'save') {
    if (busy) return;
    if (compat && !endpoint) {
      setNotice({
        text: '请输入有效的 HTTP 或 HTTPS 地址，不含账号、密码、查询参数或片段。请检查结尾是否多了引号或逗号。',
        error: true,
      });
      return;
    }
    const params: SaveProvider = compat
      ? {
          kind: 'openai_compatible',
          ...(old && { id: old.id }),
          name,
          baseUrl: url,
          ...(allowRemoteHttp && { allowRemoteHttp }),
          apiKey: withoutKey ? null : key,
          modelIds: [
            ...new Set(
              models
                .split(/\r?\n/)
                .map((s) => s.trim())
                .filter(Boolean),
            ),
          ],
        }
      : { kind: 'deepseek', ...(old && { id: old.id }), apiKey: key };
    setBusy(type);
    setNotice(undefined);
    try {
      if (type === 'test') {
        const result = await window.lure.models.test(params);
        setNotice({
          text:
            result === 'ready'
              ? '模型目录可访问；尚未发送推理请求。'
              : result === 'manual'
                ? '网关不提供模型目录，可以保存手动模型。'
                : refreshText[result],
          error: !['ready', 'manual'].includes(result),
        });
      } else {
        await window.lure.models.save(params);
        setKey('');
        onSaved();
      }
    } catch (error) {
      setNotice({ text: message(error), error: true });
    } finally {
      setBusy(undefined);
    }
  }
  const canKeepKey =
    old?.credential === 'saved' &&
    (!compat || endpoint?.baseUrl === old.baseUrl);
  const canSwitchToKeyless = compat && !!old && old.credential !== 'none';
  const keyRequired =
    !canKeepKey && !withoutKey && (!compat || canSwitchToKeyless);
  return (
    <form
      className="model-form"
      onSubmit={(event) => {
        event.preventDefault();
        void act('save');
      }}
    >
      {compat && (
        <>
          <label htmlFor={`${field}-name`}>名称</label>
          <input
            id={`${field}-name`}
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
            maxLength={120}
            placeholder="例如：私有网关"
          />
          <label htmlFor={`${field}-url`}>Base URL</label>
          <input
            id={`${field}-url`}
            type="url"
            value={url}
            onChange={(e) => changeUrl(e.target.value)}
            disabled={!!busy}
            required
            maxLength={2048}
            placeholder="https://gateway.example.com/v1"
          />
          {endpoint?.remoteHttp ? (
            <label className="model-confirm">
              <input
                type="checkbox"
                required
                disabled={!!busy}
                checked={allowRemoteHttp}
                onChange={(e) => setAllowRemoteHttp(e.target.checked)}
              />
              我了解 HTTP 会明文传输对话内容和密钥（如有），仍允许连接此网关。
            </label>
          ) : (
            <p>支持 HTTPS 和 HTTP。为保护对话内容和密钥，建议使用 HTTPS。</p>
          )}
        </>
      )}
      <label htmlFor={`${field}-key`}>API Key</label>
      <input
        id={`${field}-key`}
        type="password"
        autoComplete="off"
        spellCheck={false}
        required={keyRequired}
        disabled={!!busy || withoutKey}
        maxLength={4096}
        value={key}
        onChange={(e) => {
          setKey(e.target.value);
          setNotice(undefined);
        }}
        placeholder={
          keyRequired
            ? '输入 API Key'
            : canKeepKey && !withoutKey
              ? '已保存，留空保持不变'
              : '可选，无需认证时留空'
        }
      />
      {canSwitchToKeyless && (
        <label className="model-confirm">
          <input
            type="checkbox"
            disabled={!!busy}
            checked={withoutKey}
            onChange={(e) => {
              setWithoutKey(e.target.checked);
              setKey('');
              setNotice(undefined);
            }}
          />
          无密钥连接{old.credential !== 'missing' && '（保存后移除原密钥）'}
        </label>
      )}
      {compat && (
        <>
          <label htmlFor={`${field}-models`}>模型 ID（每行一个）</label>
          <textarea
            id={`${field}-models`}
            value={models}
            onChange={(e) => setModels(e.target.value)}
            required
            maxLength={25700}
            rows={3}
            placeholder="my-chat-model"
          />
        </>
      )}
      {notice && <p role={notice.error ? 'alert' : 'status'}>{notice.text}</p>}
      <div className="model-actions">
        <button
          className="model-button model-primary"
          type="submit"
          disabled={!!busy}
        >
          {busy === 'save' ? '正在保存…' : '保存配置'}
        </button>
        <button
          className="model-button"
          type="button"
          disabled={!!busy}
          onClick={(event) => {
            if (event.currentTarget.form?.reportValidity()) void act('test');
          }}
        >
          {busy === 'test' ? '正在测试…' : '测试连接'}
        </button>
      </div>
    </form>
  );
}

function CodexForm({
  login,
  connected,
  keepOpen,
}: {
  login: ModelSnapshot['login'];
  connected: boolean;
  keepOpen: () => void;
}) {
  const field = useId();
  const [callback, setCallback] = useState('');
  const [error, setError] = useState('');
  const busy = ['starting', 'browser', 'saving'].includes(login.state);
  async function act(kind: 'login' | 'cancel' | 'submit') {
    setError('');
    try {
      if (kind === 'login') {
        keepOpen();
        await window.lure.models.login();
      }
      if (kind === 'cancel') await window.lure.models.cancelLogin();
      if (kind === 'submit') await window.lure.models.submitCallback(callback);
      setCallback('');
    } catch (failure) {
      setError(
        kind === 'submit' &&
          failure instanceof Error &&
          failure.message === 'invalid'
          ? '请粘贴本次登录的完整回调地址。'
          : message(failure),
      );
    }
  }
  return (
    <div className="model-form">
      <p>
        在系统浏览器登录
        ChatGPT。模型来自应用内置目录，不代表账号已获得所有模型的使用权限。
      </p>
      {loginText[login.state] && <p role="status">{loginText[login.state]}</p>}
      {error && <p role="alert">{error}</p>}
      {!busy ? (
        <div className="model-actions">
          <button
            type="button"
            className="model-button model-primary"
            onClick={() => void act('login')}
          >
            {connected ? '重新授权' : '使用 ChatGPT 登录'}
          </button>
        </div>
      ) : (
        <div className="model-actions">
          <button
            className="model-button"
            type="button"
            onClick={() => void act('cancel')}
            disabled={login.state === 'saving'}
          >
            取消授权
          </button>
        </div>
      )}
      {login.state === 'browser' && login.manual && (
        <details>
          <summary>浏览器无法回跳？手动填写回调地址</summary>
          <form
            className="model-form"
            onSubmit={(event) => {
              event.preventDefault();
              void act('submit');
            }}
          >
            <label htmlFor={field}>完整回调地址</label>
            <input
              id={field}
              type="password"
              autoComplete="off"
              spellCheck={false}
              value={callback}
              maxLength={8192}
              onChange={(e) => setCallback(e.target.value)}
              required
            />
            <div className="model-actions">
              <button className="model-button" type="submit">
                提交回调
              </button>
            </div>
          </form>
        </details>
      )}
    </div>
  );
}

function ProviderCard({
  provider: p,
  edit,
  onDisconnected,
}: {
  provider: Provider;
  edit: () => void;
  onDisconnected: () => void;
}) {
  const [error, setError] = useState('');
  const [confirm, setConfirm] = useState<'disconnect' | 'remove'>();
  const [limit, setLimit] = useState(12);
  const [busy, setBusy] = useState(false);
  async function act(work: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await work();
      setConfirm(undefined);
    } catch (failure) {
      setError(message(failure));
    } finally {
      setBusy(false);
    }
  }
  return (
    <article className="model-card">
      <h3>{p.name}</h3>
      {p.baseUrl && <p className="model-wrap">{p.baseUrl}</p>}
      <p>
        {p.enabled ? '已启用' : '已停用'} · {credentialText[p.credential]}
      </p>
      {p.enabled && p.credential !== 'missing' && (
        <p aria-live="polite">{refreshText[p.refresh]}</p>
      )}
      <div className="model-actions">
        <button className="model-button" type="button" onClick={edit}>
          {p.kind === 'openai_codex' ? '管理授权' : '编辑配置'}
        </button>
        <button
          className="model-button"
          type="button"
          disabled={busy || !canUseProvider(p) || p.refresh === 'refreshing'}
          onClick={() => void act(() => window.lure.models.refresh(p.id))}
        >
          刷新模型
        </button>
        <button
          className="model-button"
          type="button"
          disabled={busy}
          onClick={() =>
            void act(() => window.lure.models.enable(p.id, !p.enabled))
          }
        >
          {p.enabled ? '停用' : '启用'}
        </button>
        {p.credential !== 'missing' && (
          <button
            className="model-button"
            type="button"
            disabled={busy}
            onClick={() => setConfirm('disconnect')}
          >
            断开连接
          </button>
        )}
        <button
          className="model-button model-danger"
          type="button"
          disabled={busy}
          onClick={() => setConfirm('remove')}
        >
          删除配置
        </button>
      </div>
      {confirm && (
        <div className="model-actions">
          <p>
            {confirm === 'remove'
              ? '删除此配置及模型目录？'
              : '断开连接并移除本机凭据（如有）？模型目录将保留。'}
          </p>
          <button
            className="model-button model-danger"
            type="button"
            disabled={busy}
            onClick={() =>
              void act(async () => {
                await window.lure.models.disconnect(p.id, confirm === 'remove');
                onDisconnected();
              })
            }
          >
            确认
          </button>
          <button
            className="model-button"
            type="button"
            onClick={() => setConfirm(undefined)}
          >
            取消
          </button>
        </div>
      )}
      {error && <p role="alert">{error}</p>}
      {p.models.length > 0 && (
        <ul className="model-list">
          {p.models.slice(0, limit).map((model) => (
            <li key={model.id}>
              <div className="model-wrap">
                <strong>{model.name}</strong>
                {model.id !== model.name && <p>{model.id}</p>}
                <p>
                  {model.manual
                    ? '手动配置'
                    : model.source === 'sdk'
                      ? 'SDK 目录'
                      : '远程目录'}
                  {model.missing && !model.manual ? ' · 不在当前目录' : ''}
                </p>
              </div>
              {p.kind === 'openai_compatible' && (
                <label className="settings-select model-vision">
                  图片输入
                  <select
                    aria-label={`图片输入 ${model.id}`}
                    disabled={busy}
                    value={String(model.visionOverride ?? 'auto')}
                    onChange={(event) => {
                      const value = event.currentTarget.value;
                      void act(() =>
                        window.lure.models.setModelVision(
                          p.id,
                          model.id,
                          value === 'auto' ? null : value === 'true',
                        ),
                      );
                    }}
                  >
                    <option value="auto">
                      自动（{model.reportedVision ? '支持' : '纯文本'}）
                    </option>
                    <option value="true">开启</option>
                    <option value="false">关闭</option>
                  </select>
                  <ChevronDown size={14} aria-hidden="true" />
                </label>
              )}
              <button
                type="button"
                className="model-button"
                aria-label={`${model.enabled ? '停用模型' : '启用模型'} ${model.id}`}
                disabled={busy}
                onClick={() =>
                  void act(() =>
                    window.lure.models.enableModel(
                      p.id,
                      model.id,
                      !model.enabled,
                    ),
                  )
                }
              >
                {model.enabled ? '已启用' : '已停用'}
              </button>
            </li>
          ))}
        </ul>
      )}
      {p.models.length > limit && (
        <button
          type="button"
          className="model-button"
          onClick={() => setLimit(limit + 24)}
        >
          显示更多模型
        </button>
      )}
    </article>
  );
}

export function ModelManagement({
  data,
  loadError,
  reload,
}: ReturnType<typeof useModelSnapshot>) {
  const [editor, setEditor] = useState<Editor>();
  const empty = data?.providers.length === 0;
  const hasGateway = data?.providers.some(
    (p) => p.kind === 'openai_compatible',
  );
  const selected =
    editor ?? (empty ? { kind: 'openai_codex' as const } : undefined);
  function select(kind: ProviderKind) {
    const provider =
      kind === 'openai_compatible'
        ? undefined
        : data?.providers.find((p) => p.kind === kind);
    setEditor({ kind, provider });
  }
  return (
    <section className="model-panel" aria-labelledby="model-settings-title">
      <header className="settings-section-heading">
        <h1 id="model-settings-title">模型设置</h1>
        <p>
          {empty
            ? '连接提供商后即可同步模型列表。'
            : '配置提供商、查看模型目录和连接状态。'}
        </p>
      </header>
      {loadError && (
        <div className="model-actions">
          <p role="alert">
            {data
              ? '无法更新模型配置，正在显示上次读取的数据。'
              : '无法读取模型配置。'}
          </p>
          <button className="model-button" type="button" onClick={reload}>
            重试加载模型配置
          </button>
        </div>
      )}
      {!data && !loadError && <p role="status">正在读取模型配置…</p>}
      {data && (
        <>
          <fieldset className="model-options">
            <legend>选择模型提供商</legend>
            {options.map((item) => (
              <button
                key={item.kind}
                className="model-button"
                type="button"
                aria-pressed={
                  selected?.kind === item.kind &&
                  !(item.kind === 'openai_compatible' && selected.provider)
                }
                onClick={() => select(item.kind)}
              >
                {item.kind === 'openai_compatible' && hasGateway
                  ? '新增 OpenAI 兼容网关'
                  : item.title}
              </button>
            ))}
          </fieldset>
          {selected && (
            <div className="model-card">
              <h3>
                {selected.provider
                  ? `配置 ${selected.provider.name}`
                  : options.find((item) => item.kind === selected.kind)
                      ?.description}
              </h3>
              {selected.kind === 'openai_codex' ? (
                <CodexForm
                  login={data.login}
                  keepOpen={() => setEditor(selected)}
                  connected={data.providers.some(
                    (p) =>
                      p.kind === 'openai_codex' && p.credential !== 'missing',
                  )}
                />
              ) : (
                <ApiForm
                  key={`${selected.kind}-${selected.provider?.id ?? 'new'}`}
                  editor={selected}
                  onSaved={() => setEditor(undefined)}
                />
              )}
            </div>
          )}
          {data.providers.map((provider) => (
            <ProviderCard
              key={provider.id}
              provider={provider}
              edit={() => setEditor({ kind: provider.kind, provider })}
              onDisconnected={() =>
                setEditor((current) =>
                  current?.provider?.id === provider.id ? undefined : current,
                )
              }
            />
          ))}
        </>
      )}
    </section>
  );
}
