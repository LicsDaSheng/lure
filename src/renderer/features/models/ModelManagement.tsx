import {
  ArrowLeft,
  ChevronRight,
  Pencil,
  Plus,
  Trash2,
  Unplug,
} from 'lucide-react';
import { useLayoutEffect, useRef, useState } from 'react';
import {
  canUseProvider,
  type ProviderKind,
  providerKind,
} from '../../../shared/models';
import { ModelCatalog } from './ModelCatalog';
import {
  ModelDialog,
  ModelSwitch,
  MoreActions,
  modelError,
  type Provider,
  ProviderIcon,
  providerOptions,
} from './ModelUI';
import { canUseModel, useModelPreferences } from './model-preferences';
import { ApiForm, CodexForm } from './ProviderForm';
import type { useModelSnapshot } from './useModelSnapshot';

function ProviderChoices({
  providers,
  add,
  view,
}: {
  providers: Provider[];
  add: (kind: ProviderKind) => void;
  view: (id: string) => void;
}) {
  return (
    <div className="provider-choices">
      {providerKind.options.map((kind) => {
        const item = providerOptions[kind];
        const existing =
          kind === 'openai_compatible'
            ? undefined
            : providers.find((p) => p.kind === kind);
        return (
          <button
            key={kind}
            className="provider-choice"
            type="button"
            aria-label={existing ? `查看 ${item.title}` : item.title}
            onClick={() => (existing ? view(existing.id) : add(kind))}
          >
            <ProviderIcon kind={kind} />
            <span className="provider-label">
              <strong>{item.title}</strong>
              <span>{item.description}</span>
            </span>
            {existing && <span className="catalog-tag">已添加</span>}
            <ChevronRight size={16} aria-hidden="true" />
          </button>
        );
      })}
    </div>
  );
}

function connection(p: Provider) {
  const edit = p.kind === 'openai_codex' ? '管理授权' : '编辑配置';
  if (!p.enabled) return { text: '已停用', tone: 'muted', edit };
  if (p.credential === 'missing')
    return { text: '未连接', tone: 'muted', edit: '重新连接' };
  if (p.credential === 'reauth')
    return { text: '授权已失效', tone: 'error', edit: '重新授权' };
  if (p.credential === 'unavailable')
    return { text: '无法读取凭据', tone: 'error', edit };
  if (p.refresh === 'refreshing')
    return { text: '正在同步模型…', tone: 'muted', edit };
  if (p.credential === 'expired')
    return { text: '授权已过期，等待续期', tone: 'warning', edit: '重新授权' };
  if (p.refresh === 'auth')
    return { text: '目录认证失败', tone: 'error', edit: '更新密钥' };
  if (p.refresh === 'storage')
    return { text: '无法读取凭据或保存目录', tone: 'error', edit };
  if (p.refresh === 'unavailable')
    return {
      text: p.models.length ? '同步失败，保留上次结果' : '无法同步模型',
      tone: 'warning',
      edit,
    };
  if (p.refresh === 'manual')
    return { text: '使用手动模型', tone: 'muted', edit };
  if (p.refresh === 'idle') return { text: '尚未同步', tone: 'muted', edit };
  return {
    text: p.kind === 'openai_codex' ? '已授权' : '已连接',
    tone: 'success',
    edit,
  };
}

function ProviderRow({
  provider: p,
  view,
  edit,
  removed,
}: {
  provider: Provider;
  view?: () => void;
  edit: () => void;
  removed: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [confirm, setConfirm] = useState<'disconnect' | 'remove'>();
  const state = connection(p);
  const count = p.models.filter((m) => canUseModel(p, m)).length;
  const remove = confirm === 'remove';
  async function act(work: () => Promise<void>) {
    setBusy(true);
    setError('');
    try {
      await work();
    } catch (e) {
      setError(modelError(e));
    } finally {
      setBusy(false);
    }
  }
  const label = (
    <>
      <ProviderIcon kind={p.kind} />
      <span className="provider-label">
        {view ? (
          <strong>{p.name}</strong>
        ) : (
          <h1 id="model-settings-title">{p.name}</h1>
        )}
        <span className="provider-summary" aria-live="polite">
          <span className="provider-state" data-tone={state.tone}>
            {state.text}
          </span>
          <span>
            {count} / {p.models.length} 个模型可选
          </span>
        </span>
        {view && p.kind === 'openai_compatible' && (
          <span className="provider-address" title={p.baseUrl ?? undefined}>
            {p.baseUrl}
          </span>
        )}
      </span>
    </>
  );
  function ask(action: 'disconnect' | 'remove' | undefined) {
    setError('');
    setConfirm(action);
  }
  return (
    <div className="provider-item">
      <div className="settings-row provider-row">
        {view ? (
          <button
            type="button"
            className="provider-open"
            aria-label={`管理 ${p.name}`}
            onClick={view}
          >
            {label}
          </button>
        ) : (
          <div className="provider-identity">{label}</div>
        )}
        <div className="catalog-controls">
          <ModelSwitch
            label={`启用提供商 ${p.name}`}
            checked={p.enabled}
            disabled={busy}
            change={(checked) =>
              void act(() => window.lure.models.enable(p.id, checked))
            }
          />
          <MoreActions
            label={`${p.name} 的更多操作`}
            disabled={busy}
            actions={[
              ...(view ? [{ text: state.edit, icon: Pencil, run: edit }] : []),
              ...(p.credential !== 'missing'
                ? [
                    {
                      text: '断开连接',
                      icon: Unplug,
                      run: () => ask('disconnect'),
                    },
                  ]
                : []),
              {
                text: '删除配置',
                icon: Trash2,
                run: () => ask('remove'),
                danger: true,
              },
            ]}
          />
          {view && (
            <ChevronRight
              className="provider-chevron"
              size={16}
              aria-hidden="true"
            />
          )}
        </div>
      </div>
      {!view && (
        <div className="provider-config catalog-line">
          <div>
            {p.baseUrl && <p>{p.baseUrl}</p>}
            {p.kind === 'openai_codex' ? (
              <p>使用 ChatGPT 账号授权，实际使用权限以账号为准。</p>
            ) : (
              <p>
                {p.credential === 'saved'
                  ? 'API Key 已保存'
                  : p.credential === 'none'
                    ? '无密钥连接'
                    : '未配置可用的 API Key'}
              </p>
            )}
          </div>
          <div className="model-actions">
            {p.refresh === 'unavailable' && canUseProvider(p) && (
              <button
                type="button"
                className="model-link"
                disabled={busy}
                onClick={() => void act(() => window.lure.models.refresh(p.id))}
              >
                重试同步
              </button>
            )}
            <button
              type="button"
              className="model-button"
              disabled={busy}
              onClick={edit}
            >
              {state.edit}
            </button>
          </div>
        </div>
      )}
      {!confirm && error && <p role="alert">{error}</p>}
      {confirm && (
        <ModelDialog
          title={remove ? '删除配置？' : '断开连接？'}
          close={() => ask(undefined)}
          danger
          busy={busy}
          error={error}
          primary={remove ? '删除配置' : '断开连接'}
          submit={() =>
            void act(async () => {
              await window.lure.models.disconnect(p.id, remove);
              ask(undefined);
              if (remove) removed();
            })
          }
        >
          <p>
            {remove
              ? `将删除「${p.name}」的连接配置、凭据和模型目录，此操作无法撤销。`
              : `将移除「${p.name}」的本机连接凭据，保留配置和模型目录。`}
          </p>
          <p>所有项目将无法继续使用该提供商，已有的对话记录不会被删除。</p>
        </ModelDialog>
      )}
    </div>
  );
}

type Modal =
  { type: 'add' } | { type: 'edit'; kind: ProviderKind; provider?: Provider };

export function ModelManagement({
  data,
  loadError,
  reload,
  leave,
}: ReturnType<typeof useModelSnapshot> & { leave?: () => void }) {
  const [modal, setModal] = useState<Modal>();
  const [detailId, setDetailId] = useState<string>();
  const [justSaved, setJustSaved] = useState(false);
  const panel = useRef<HTMLElement>(null);
  const scroll = useRef(0);
  const { clearProvider } = useModelPreferences();
  const detail = data?.providers.find((p) => p.id === detailId);
  const activeId = detail?.id;
  const hasChoice = detail?.models.some((m) => canUseModel(detail, m));
  useLayoutEffect(() => {
    const pane = panel.current?.parentElement;
    if (pane) pane.scrollTop = activeId ? 0 : scroll.current;
  }, [activeId]);
  const close = () => setModal(undefined);
  function view(id?: string, saved = false) {
    if (!detail && id)
      scroll.current = panel.current?.parentElement?.scrollTop ?? 0;
    close();
    setJustSaved(saved);
    setDetailId(id);
  }
  function saved(id: string, changedEndpoint = false) {
    if (changedEndpoint) clearProvider(id);
    view(id, true);
  }
  const choices = data && (
    <ProviderChoices
      providers={data.providers}
      view={view}
      add={(kind) => setModal({ type: 'edit', kind })}
    />
  );
  function row(provider: Provider, overview = false) {
    return (
      <ProviderRow
        key={provider.id}
        provider={provider}
        view={overview ? () => view(provider.id) : undefined}
        edit={() => setModal({ type: 'edit', kind: provider.kind, provider })}
        removed={() => {
          clearProvider(provider.id);
          view();
        }}
      />
    );
  }
  return (
    <section
      className="model-settings-view"
      aria-labelledby="model-settings-title"
      ref={panel}
    >
      {detail ? (
        <button
          type="button"
          className="model-back"
          aria-label="返回模型设置"
          onClick={() => view()}
        >
          <ArrowLeft size={15} />
          模型设置
        </button>
      ) : (
        <header className="settings-section-heading catalog-line">
          <div>
            <h1 id="model-settings-title">模型设置</h1>
            <p>
              {data?.providers.length === 0
                ? '连接模型提供商，在对话中使用你需要的模型。'
                : '管理模型服务和对话中可选择的模型。'}
            </p>
          </div>
          {!!data?.providers.length && (
            <button
              type="button"
              className="model-button model-primary"
              onClick={() => setModal({ type: 'add' })}
            >
              <Plus size={15} />
              添加提供商
            </button>
          )}
        </header>
      )}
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
      {data &&
        (detail ? (
          <>
            {row(detail)}
            {justSaved && detail.credential !== 'missing' && (
              <div className="catalog-line model-saved" role="status">
                <span>
                  配置已保存。
                  {hasChoice
                    ? '在工作区的对话输入框下方选择模型。'
                    : detail.enabled
                      ? '同步后请确认已启用所需模型。'
                      : '启用提供商后即可使用。'}
                </span>
                {leave && hasChoice && (
                  <button className="model-link" type="button" onClick={leave}>
                    前往工作区
                  </button>
                )}
                <button
                  type="button"
                  className="model-link"
                  onClick={() => setJustSaved(false)}
                >
                  知道了
                </button>
              </div>
            )}
            <ModelCatalog key={`catalog-${detail.id}`} provider={detail} />
          </>
        ) : data.providers.length > 0 ? (
          <>
            <h2 className="provider-heading">已添加的提供商</h2>
            {data.providers.map((p) => row(p, true))}
          </>
        ) : (
          <>
            <h2 className="provider-heading">选择模型提供商</h2>
            {choices}
          </>
        ))}
      {data && modal?.type === 'add' && (
        <ModelDialog title="添加提供商" close={close}>
          {choices}
        </ModelDialog>
      )}
      {data &&
        modal?.type === 'edit' &&
        (modal.kind === 'openai_codex' ? (
          <CodexForm
            data={data}
            provider={modal.provider}
            close={close}
            saved={saved}
          />
        ) : (
          <ApiForm
            kind={modal.kind}
            provider={modal.provider}
            close={close}
            saved={saved}
          />
        ))}
    </section>
  );
}
