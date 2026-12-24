import { ChevronDown, Eye, EyeOff, ListRestart, Plus } from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import {
  apiKey,
  type CatalogEntry,
  type DiscoverProvider,
  type DiscoveryResult,
  type LoginState,
  type ModelSnapshot,
  modelId,
  parseModelEndpoint,
  type SaveProvider,
} from '../../../shared/models';
import {
  ModelDialog,
  ModelName,
  ModelSearch,
  matchesModel,
  modelError,
  type Provider,
  providerOptions,
} from './ModelUI';

type FormProps = {
  provider?: Provider;
  close: () => void;
  saved: (id: string, changedEndpoint?: boolean) => void;
};

const loginText: Partial<Record<LoginState, string>> = {
  starting: '正在准备授权…',
  browser: '请在系统浏览器中完成授权，完成后此窗口将自动关闭。',
  saving: '正在安全保存凭据…',
  failed: '无法完成授权，请检查网络和通用设置中的代理后重试。',
  timeout: '授权已超时，请重试。',
  storage: '无法安全保存凭据，请检查系统钥匙串或密钥存储。',
};

export function CodexForm({
  provider,
  close,
  saved,
  data,
}: FormProps & { data: ModelSnapshot }) {
  const { login } = data;
  const [callback, setCallback] = useState('');
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const attempt = useRef<ModelSnapshot['login'] | undefined>(undefined);
  const waiting = login.state === 'starting' || login.state === 'browser';
  const busy = pending || login.state === 'saving';
  const manual = login.state === 'browser' && login.manual;
  // 重新授权时，打开弹窗的快照可能仍保留上次成功状态。
  useEffect(() => {
    if (
      attempt.current &&
      attempt.current !== login &&
      login.state === 'connected'
    ) {
      const codex = data.providers.find((item) => item.kind === 'openai_codex');
      if (codex) {
        attempt.current = undefined;
        saved(codex.id);
      }
    }
  }, [login, data.providers, saved]);
  async function act(action: 'cancel' | 'login' | 'submit') {
    setPending(true);
    setError('');
    try {
      if (action === 'cancel') {
        await window.lure.models.cancelLogin();
        close();
      } else if (action === 'login') {
        attempt.current = login;
        await window.lure.models.login();
      } else await window.lure.models.submitCallback(callback);
      setCallback('');
    } catch (failure) {
      if (action === 'login') attempt.current = undefined;
      setError(
        action === 'submit' &&
          failure instanceof Error &&
          failure.message === 'invalid'
          ? '请粘贴本次登录的完整回调地址。'
          : modelError(failure),
      );
    } finally {
      setPending(false);
    }
  }
  return (
    <ModelDialog
      title="OpenAI Codex"
      busy={busy}
      close={waiting ? () => void act('cancel') : close}
      cancel={waiting ? '取消授权' : '取消'}
      error={error}
      primary={
        manual
          ? '提交回调'
          : waiting || busy
            ? undefined
            : provider && provider.credential !== 'missing'
              ? '重新授权'
              : '使用 ChatGPT 登录'
      }
      submit={
        waiting && !manual
          ? undefined
          : () => void act(manual ? 'submit' : 'login')
      }
    >
      <p>
        在系统浏览器登录 ChatGPT，无需 API
        Key。模型来自内置目录，实际使用权限以账号为准。
      </p>
      {loginText[login.state] && <p role="status">{loginText[login.state]}</p>}
      {manual && (
        <label className="model-field">
          浏览器无法回跳？粘贴完整回调地址
          <input
            type="password"
            autoComplete="off"
            spellCheck={false}
            value={callback}
            maxLength={8192}
            onChange={(e) => setCallback(e.target.value)}
            required
          />
        </label>
      )}
    </ModelDialog>
  );
}

export function parseManualIds(raw: string) {
  const ids = new Set<string>();
  for (const [index, line] of raw.split(/\r?\n/).entries()) {
    if (!line.trim()) continue;
    const parsed = modelId.safeParse(line);
    if (!parsed.success)
      return `第 ${index + 1} 行的模型 ID 无效，请去掉空格并限制在 256 个字符内。`;
    ids.add(parsed.data);
  }
  if (ids.size > 100) return '每个网关最多添加 100 个手动模型。';
  return [...ids];
}

export function ManualInput({
  value,
  change,
}: {
  value: string;
  change: (value: string) => void;
}) {
  const field = useRef<HTMLLabelElement>(null);
  useLayoutEffect(() => {
    field.current?.scrollIntoView?.({ block: 'nearest' });
  }, []);
  return (
    <label className="model-field" ref={field}>
      模型 ID（每行一个）
      <textarea
        spellCheck={false}
        rows={3}
        maxLength={25700}
        value={value}
        onChange={(e) => change(e.target.value)}
        placeholder="my-chat-model"
      />
    </label>
  );
}

function DiscoveryList({
  models,
  selected,
  select,
}: {
  models: CatalogEntry[];
  selected: Set<string>;
  select: (ids: Set<string>) => void;
}) {
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(50);
  const list = useRef<HTMLDivElement>(null);
  // 小窗口里结果可能在表单可视区域下方，首次展开时露出选择区。
  useLayoutEffect(() => {
    list.current?.scrollIntoView?.({ block: 'nearest' });
  }, []);
  const matches = models.filter((item) => matchesModel(item, query));
  const all =
    matches.length > 0 && matches.every((item) => selected.has(item.id));
  function toggle(items: CatalogEntry[], checked: boolean) {
    const next = new Set(selected);
    for (const item of items) {
      if (checked) next.add(item.id);
      else next.delete(item.id);
    }
    select(next);
  }
  return (
    <div className="model-discovery" ref={list}>
      <div className="catalog-line">
        <strong>选择要启用的模型 · 已选 {selected.size}</strong>
        <button
          type="button"
          className="model-link"
          disabled={!matches.length}
          onClick={() => toggle(matches, !all)}
        >
          {all ? '取消全选' : '全选'}
          {query.trim() && `匹配项 (${matches.length})`}
        </button>
      </div>
      <ModelSearch
        query={query}
        change={(text) => {
          setQuery(text);
          setLimit(50);
        }}
      />
      <div className="model-choices">
        {matches.slice(0, limit).map((model) => (
          <label key={model.id}>
            <input
              type="checkbox"
              aria-label={model.id}
              checked={selected.has(model.id)}
              onChange={(e) => toggle([model], e.target.checked)}
            />
            <ModelName model={model} />
            {model.reportedVision && <span className="catalog-tag">视觉</span>}
          </label>
        ))}
        {!matches.length && <p>未找到匹配的模型</p>}
        {matches.length > limit && (
          <button
            className="model-link"
            type="button"
            onClick={() => setLimit(limit + 50)}
          >
            显示更多模型
          </button>
        )}
      </div>
    </div>
  );
}

const failureText = {
  manual: '未找到模型目录，请检查接口地址或手动添加模型。',
  auth: '认证失败，请检查 API Key 和账号权限。',
  unavailable: '无法获取模型列表，请检查接口地址、网络或代理设置。',
};

export function ApiForm({
  kind,
  provider: old,
  close,
  saved,
}: FormProps & { kind: 'openai_compatible' | 'deepseek' }) {
  const field = useId();
  const compat = kind === 'openai_compatible';
  const [name, setName] = useState(old?.name ?? '');
  const [url, setUrl] = useState(old?.baseUrl ?? '');
  const [key, setKey] = useState('');
  const [visible, setVisible] = useState(false);
  const [withoutKey, setWithoutKey] = useState(false);
  const [allowRemoteHttp, setAllowRemoteHttp] = useState(false);
  const [busy, setBusy] = useState<'discover' | 'save'>();
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [catalog, setCatalog] = useState<CatalogEntry[]>();
  const [selected, setSelected] = useState(new Set<string>());
  const [manual, setManual] = useState(false);
  const [ids, setIds] = useState('');
  const endpoint = compat ? parseModelEndpoint(url) : undefined;
  const sameUrl = !compat || (!!old && endpoint?.baseUrl === old.baseUrl);
  const canKeepKey = sameUrl && old?.credential === 'saved';
  const canRemoveKey = compat && old && old.credential !== 'none';
  const keyRequired = !canKeepKey && !withoutKey && (!compat || !!canRemoveKey);
  const choosing = compat && !sameUrl;
  const dirty = !!(
    key ||
    withoutKey ||
    name !== (old?.name ?? '') ||
    url !== (old?.baseUrl ?? '') ||
    selected.size ||
    ids
  );
  function invalidate() {
    setNotice('');
    setError('');
    setCatalog(undefined);
    setSelected(new Set());
  }
  function address(value: string) {
    invalidate();
    if (endpoint && endpoint.baseUrl !== parseModelEndpoint(value)?.baseUrl) {
      setKey('');
      setVisible(false);
    }
    setUrl(value);
    setWithoutKey(false);
    setAllowRemoteHttp(false);
  }
  function validate() {
    if (compat && !endpoint)
      return '请输入有效的 HTTP 或 HTTPS 地址，不含账号、密码、查询参数或片段。请检查结尾是否多了引号或逗号。';
    if (endpoint?.remoteHttp && !allowRemoteHttp)
      return '请确认明文传输风险后再连接。';
    if (keyRequired && !key.trim()) return '请输入 API Key。';
    if (!apiKey.safeParse(key).success)
      return 'API Key 含有无效字符，请检查后重试。';
  }
  function gateway(): DiscoverProvider {
    return {
      kind: 'openai_compatible',
      ...(old && { id: old.id }),
      baseUrl: url.trim(),
      apiKey: withoutKey ? null : key.trim(),
      ...(allowRemoteHttp && { allowRemoteHttp }),
    };
  }
  const deepseek = {
    kind: 'deepseek' as const,
    ...(old && { id: old.id }),
    apiKey: key.trim(),
  };
  async function discover() {
    const invalid = validate();
    if (invalid) return setError(invalid);
    setBusy('discover');
    setError('');
    setNotice('');
    try {
      if (!compat) {
        const state = await window.lure.models.test(deepseek);
        if (state === 'ready') setNotice('模型目录可访问；尚未发送推理请求。');
        else
          setError(
            state === 'auth' ? failureText.auth : failureText.unavailable,
          );
        return;
      }
      const result: DiscoveryResult = await window.lure.models.discover(
        gateway(),
      );
      if (result.state !== 'ready' || !result.models.length) {
        invalidate();
        if (result.state === 'manual' || result.state === 'ready') {
          setNotice(
            result.state === 'manual'
              ? failureText.manual
              : '目录为空，可以手动添加模型。',
          );
          setManual(true);
        } else setError(failureText[result.state]);
        return;
      }
      const entries = result.models;
      setCatalog(entries);
      setSelected(
        new Set(entries.filter((m) => selected.has(m.id)).map((m) => m.id)),
      );
      setNotice(`已获取 ${entries.length} 个模型，尚未发送推理请求。`);
    } catch (e) {
      setError(modelError(e));
    } finally {
      setBusy(undefined);
    }
  }
  async function save() {
    const invalid = validate();
    if (invalid) return setError(invalid);
    let input: SaveProvider = deepseek;
    if (compat) {
      if (!name.trim()) return setError('请为这个网关填写名称。');
      // 仅编辑连接时沿用手动项，不把远程目录转为手动，也不重置已有开关。
      const modelIds = choosing
        ? parseManualIds(ids)
        : (old?.models.filter((m) => m.manual).map((m) => m.id) ?? []);
      if (typeof modelIds === 'string') return setError(modelIds);
      if (choosing && !selected.size && !modelIds.length)
        return setError('请获取列表并勾选模型，或手动添加至少一个模型 ID。');
      input = {
        ...gateway(),
        name: name.trim(),
        modelIds,
        ...(choosing && {
          enabledModelIds: [...new Set([...selected, ...modelIds])],
        }),
      };
    }
    setBusy('save');
    setError('');
    try {
      const id = await window.lure.models.save(input);
      setKey('');
      saved(id, !!old && !sameUrl);
    } catch (e) {
      setError(modelError(e));
    } finally {
      setBusy(undefined);
    }
  }
  return (
    <ModelDialog
      title={old ? `编辑 ${old.name}` : `添加 ${providerOptions[kind].title}`}
      error={error}
      busy={busy === 'save'}
      dirty={dirty}
      close={close}
      submit={busy ? undefined : () => void save()}
      primary={busy === 'save' ? '正在保存…' : old ? '保存修改' : '保存并启用'}
    >
      <fieldset className="model-fields" disabled={!!busy}>
        {compat && (
          <>
            <label className="model-field">
              名称
              <input
                required
                maxLength={120}
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                  setError('');
                }}
                placeholder="例如：私有网关"
              />
            </label>
            <label className="model-field">
              接口地址 (Base URL)
              <input
                type="url"
                required
                maxLength={2048}
                spellCheck={false}
                value={url}
                onChange={(e) => address(e.target.value)}
                placeholder="https://gateway.example.com/v1"
              />
            </label>
            {endpoint?.remoteHttp && (
              <label className="model-caution">
                <input
                  type="checkbox"
                  required
                  checked={allowRemoteHttp}
                  onChange={(e) => {
                    setAllowRemoteHttp(e.target.checked);
                    invalidate();
                  }}
                />
                我了解 HTTP 会明文传输对话内容和密钥（如有），仍允许连接此网关。
              </label>
            )}
            {old && !sameUrl && (
              <p className="model-caution">
                更换地址会清除原密钥、模型列表、图片输入偏好、默认和常用设置，请重新选择模型。
              </p>
            )}
          </>
        )}
        <div className="model-field">
          <label htmlFor={`${field}-key`}>
            API Key{!keyRequired && !canKeepKey && '（可选）'}
          </label>
          <div className="model-secret">
            <input
              id={`${field}-key`}
              type={visible ? 'text' : 'password'}
              autoComplete="off"
              spellCheck={false}
              maxLength={4096}
              required={keyRequired}
              disabled={withoutKey}
              value={key}
              onChange={(e) => {
                setKey(e.target.value);
                invalidate();
              }}
              placeholder={
                keyRequired
                  ? '输入 API Key'
                  : canKeepKey && !withoutKey
                    ? '已保存，留空保持不变'
                    : '无需认证时留空'
              }
            />
            {key && (
              <button
                type="button"
                className="model-icon-button"
                aria-label={visible ? '隐藏密钥' : '显示密钥'}
                onClick={() => setVisible(!visible)}
              >
                {visible ? <EyeOff size={16} /> : <Eye size={16} />}
              </button>
            )}
          </div>
        </div>
        {canRemoveKey && (
          <label className="model-caution">
            <input
              type="checkbox"
              checked={withoutKey}
              onChange={(e) => {
                setWithoutKey(e.target.checked);
                setKey('');
                setVisible(false);
                invalidate();
              }}
            />
            无密钥连接{old.credential !== 'missing' && '（保存后移除原密钥）'}
          </label>
        )}
        <div className="catalog-line">
          <button
            className="model-button"
            type="button"
            onClick={() => void discover()}
          >
            <ListRestart size={15} />
            {busy === 'discover'
              ? '正在获取…'
              : choosing
                ? '获取模型列表'
                : '测试连接'}
          </button>
          {choosing && (
            <button
              type="button"
              className="model-link"
              aria-expanded={manual}
              onClick={() => {
                setManual(!manual);
                setError('');
              }}
            >
              {manual ? <ChevronDown size={15} /> : <Plus size={15} />}
              手动添加模型
              {!manual && ids.trim() && ` (${ids.trim().split(/\n/).length})`}
            </button>
          )}
        </div>
        {notice && <p role="status">{notice}</p>}
        {choosing && manual && (
          <ManualInput
            value={ids}
            change={(value) => {
              setIds(value);
              setError('');
            }}
          />
        )}
        {choosing && catalog && (
          <DiscoveryList
            models={catalog}
            selected={selected}
            select={(next) => {
              setSelected(next);
              setError('');
            }}
          />
        )}
      </fieldset>
    </ModelDialog>
  );
}
