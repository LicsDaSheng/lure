import {
  CheckCircle2,
  ChevronDown,
  CirclePlay,
  Plus,
  RefreshCw,
  Star,
  Trash2,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import type { ThinkingCatalog } from '../../../shared/chat';
import {
  canUseProvider,
  gatewayVision,
  type ProviderModel,
} from '../../../shared/models';
import {
  ModelDialog,
  ModelName,
  ModelSearch,
  ModelSwitch,
  MoreActions,
  matchesModel,
  modelError,
  type Provider,
} from './ModelUI';
import { canUseModel, useModelPreferences } from './model-preferences';
import { ManualInput, parseManualIds } from './ProviderForm';

function ProbeDialog({
  provider,
  model,
  close,
}: {
  provider: Provider;
  model: ProviderModel;
  close: () => void;
}) {
  const [state, setState] = useState<'idle' | 'testing' | 'success' | 'failed'>(
    'idle',
  );
  async function test() {
    setState('testing');
    try {
      const ok = await window.lure.models.probe(provider.id, model.id);
      setState(ok ? 'success' : 'failed');
    } catch {
      setState('failed');
    }
  }
  return (
    <ModelDialog
      title="测试模型"
      close={close}
      cancel={
        state === 'success' ? '完成' : state === 'testing' ? '关闭' : '取消'
      }
      primary={
        state === 'success'
          ? undefined
          : state === 'testing'
            ? '正在测试…'
            : state === 'failed'
              ? '重新测试'
              : '发送测试请求'
      }
      submit={
        state === 'testing' ||
        state === 'success' ||
        !canUseModel(provider, model)
          ? undefined
          : () => void test()
      }
    >
      <strong>
        {provider.name} · {model.id}
      </strong>
      {state === 'success' ? (
        <p role="status">测试通过，已收到模型回复。</p>
      ) : state === 'testing' ? (
        <p role="status">已发送测试请求，关闭窗口不会撤销本次调用。</p>
      ) : (
        <>
          <p>
            将向该模型发送一条简短的测试消息，不附带对话记录、项目内容或工具。此操作可能消耗额度或产生费用。
          </p>
          {state === 'failed' && (
            <p role="alert">
              未收到有效回复，请检查模型 ID、使用权限和网络后重试。
            </p>
          )}
        </>
      )}
    </ModelDialog>
  );
}

function ManualDialog({
  provider,
  remove,
  close,
}: {
  provider: Provider;
  remove?: ProviderModel;
  close: () => void;
}) {
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function save() {
    const ids = new Set(
      provider.models.filter((model) => model.manual).map((model) => model.id),
    );
    if (remove) ids.delete(remove.id);
    else {
      const next = parseManualIds(value);
      if (typeof next === 'string') return setError(next);
      if (!next.length) return setError('请填写模型 ID。');
      if (next.every((id) => ids.has(id)))
        return setError('这些手动模型已存在。');
      for (const id of next) ids.add(id);
      if (ids.size > 100) return setError('每个网关最多添加 100 个手动模型。');
    }
    setBusy(true);
    try {
      await window.lure.models.setManualModels(provider.id, [...ids]);
      close();
    } catch (e) {
      setError(modelError(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <ModelDialog
      title={remove ? '移除手动模型？' : '添加模型'}
      close={close}
      busy={busy}
      dirty={!!value}
      error={error}
      primary={remove ? '移除' : '添加模型'}
      danger={!!remove}
      submit={() => void save()}
    >
      {remove ? (
        <p>
          从「{provider.name}」移除手动配置的 {remove.id}
          。如果远程目录也包含该模型，它仍会保留在列表中。
        </p>
      ) : (
        <>
          <p>
            手动模型不依赖「{provider.name}
            」的远程目录。新模型将自动启用，已存在的模型保留原开关。
          </p>
          <ManualInput
            value={value}
            change={(text) => {
              setValue(text);
              setError('');
            }}
          />
        </>
      )}
    </ModelDialog>
  );
}

function ImageInput({
  model,
  disabled,
  change,
}: {
  model: ProviderModel;
  disabled: boolean;
  change: (vision: boolean | null) => void;
}) {
  return (
    <label className="settings-select model-vision">
      图片输入
      <select
        aria-label={`图片输入 ${model.id}`}
        disabled={disabled}
        value={String(model.visionOverride ?? 'auto')}
        onChange={(event) => {
          const value = event.currentTarget.value;
          change(value === 'auto' ? null : value === 'true');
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
  );
}

type Filter = 'all' | 'enabled' | 'disabled' | 'favorite' | 'vision';
const filters: [Filter, string][] = [
  ['all', '全部'],
  ['enabled', '已启用'],
  ['disabled', '未启用'],
  ['favorite', '常用'],
  ['vision', '支持视觉'],
];
const pageSize = 40;

function useCapabilities(kind: Provider['kind']) {
  const [levels, setLevels] = useState<ThinkingCatalog['levels']>([]);
  useEffect(() => {
    if (kind === 'openai_compatible' || !window.lure.chat) return;
    let active = true;
    void window.lure.chat
      .levels()
      .then((result) => {
        if (active)
          setLevels(result.levels.filter((entry) => entry.kind === kind));
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [kind]);
  return new Map(levels.map((entry) => [entry.modelId, entry]));
}

export function ModelCatalog({ provider: p }: { provider: Provider }) {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [limit, setLimit] = useState(pageSize);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [dialog, setDialog] = useState<
    | { type: 'test'; model: ProviderModel }
    | { type: 'manual'; remove?: ProviderModel }
  >();
  const levels = useCapabilities(p.kind);
  const prefs = useModelPreferences();
  const close = () => setDialog(undefined);
  const hasVision = (model: ProviderModel) =>
    p.kind === 'openai_compatible'
      ? gatewayVision(model)
      : !!levels.get(model.id)?.vision;
  const enabled = p.models.filter((m) => m.enabled).length;
  const counts = {
    all: p.models.length,
    enabled,
    disabled: p.models.length - enabled,
    favorite: p.models.filter((m) => prefs.isFavorite(p.id, m.id)).length,
    vision: p.models.filter(hasVision).length,
  };
  const matches = p.models.filter((model) => {
    if (filter === 'vision' && !hasVision(model)) return false;
    if (filter === 'favorite' && !prefs.isFavorite(p.id, model.id))
      return false;
    if (filter === 'enabled' && !model.enabled) return false;
    if (filter === 'disabled' && model.enabled) return false;
    return matchesModel(model, query);
  });
  const toEnable = matches.filter(
    (m) => !m.enabled && (!m.missing || m.manual),
  );
  const toDisable = matches.filter(
    (m) => m.enabled && (!m.missing || m.manual),
  );
  async function act(work: () => Promise<void>) {
    if (busy) return;
    setError('');
    setBusy(true);
    try {
      await work();
    } catch (e) {
      setError(modelError(e));
    } finally {
      setBusy(false);
    }
  }
  function batch(items: ProviderModel[], checked: boolean) {
    void act(() =>
      window.lure.models.enableModels(
        p.id,
        items.map((m) => m.id),
        checked,
      ),
    );
  }
  const refreshing = p.refresh === 'refreshing';
  const filtered = filter !== 'all' || !!query.trim();
  return (
    <section className="model-catalog" aria-label="模型管理">
      <div className="catalog-line">
        <h2>模型管理</h2>
        <div className="model-actions">
          <button
            type="button"
            className="model-icon-button"
            aria-label="刷新模型"
            title="刷新模型"
            disabled={busy || !canUseProvider(p) || refreshing}
            onClick={() => void act(() => window.lure.models.refresh(p.id))}
          >
            <RefreshCw
              size={15}
              className={refreshing ? 'catalog-refreshing' : undefined}
            />
          </button>
          {p.kind === 'openai_compatible' && (
            <button
              type="button"
              className="model-button"
              disabled={busy}
              onClick={() => setDialog({ type: 'manual' })}
            >
              <Plus size={15} />
              添加模型
            </button>
          )}
        </div>
      </div>
      <p className="catalog-hint">
        {canUseProvider(p)
          ? '开关对所有项目生效。星标模型在对话选择器中置顶。'
          : '当前提供商不可用，已保留模型开关，重新连接并启用后生效。'}
      </p>
      {p.models.length > 0 && (
        <>
          <ModelSearch
            query={query}
            change={(text) => {
              setQuery(text);
              setLimit(pageSize);
            }}
          />
          <div className="catalog-line catalog-toolbar">
            <div className="catalog-filters">
              {filters.map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  aria-pressed={filter === key}
                  onClick={() => {
                    setFilter(key);
                    setLimit(pageSize);
                  }}
                >
                  {label} <span>{counts[key]}</span>
                </button>
              ))}
            </div>
            <div className="catalog-batch">
              <button
                type="button"
                className="model-link"
                disabled={busy || !toEnable.length}
                onClick={() => batch(toEnable, true)}
              >
                {filtered ? `启用匹配项 (${toEnable.length})` : '全部启用'}
              </button>
              <button
                type="button"
                className="model-link"
                disabled={busy || !toDisable.length}
                onClick={() => batch(toDisable, false)}
              >
                {filtered ? `停用匹配项 (${toDisable.length})` : '全部停用'}
              </button>
            </div>
          </div>
        </>
      )}
      {error && <p role="alert">{error}</p>}
      {!matches.length && (
        <p role="status" className="catalog-empty">
          {p.models.length
            ? filtered && filter === 'favorite' && !query.trim()
              ? '点击模型旁的星标，将其设为常用。'
              : '没有匹配的模型，请更换筛选条件。'
            : refreshing
              ? '正在获取模型…'
              : !canUseProvider(p)
                ? '连接并启用提供商后即可同步模型。'
                : p.kind === 'openai_compatible'
                  ? '暂无模型，请刷新或手动添加模型。'
                  : '暂无模型，请检查连接或刷新模型。'}
        </p>
      )}
      <ul>
        {matches.slice(0, limit).map((model) => {
          const missing = model.missing && !model.manual;
          const active = canUseModel(p, model);
          const preferred = prefs.isDefault(p.id, model.id);
          const favorite = prefs.isFavorite(p.id, model.id);
          const caps = levels.get(model.id);
          const star = `${favorite ? '取消常用' : '设为常用'} ${model.id}`;
          return (
            <li key={model.id} className="settings-row catalog-model">
              <div className="catalog-description">
                <ModelName model={model} />
                {preferred && (
                  <span className="catalog-tag" data-active={active}>
                    {active ? '新对话默认' : '默认 · 不可用'}
                  </span>
                )}
                {missing && <span className="catalog-tag">目录已移除</span>}
                {model.manual && <span className="catalog-tag">手动添加</span>}
                {hasVision(model) && <span className="catalog-tag">视觉</span>}
                {caps?.fastMode && (
                  <span className="catalog-tag">快速模式</span>
                )}
                {caps?.contextWindow && (
                  <span
                    className="catalog-tag"
                    title={`上下文长度：${caps.contextWindow} tokens`}
                  >
                    {Math.round(caps.contextWindow / 1000)}K 上下文
                  </span>
                )}
              </div>
              <div className="catalog-controls">
                <button
                  type="button"
                  className="model-icon-button catalog-star"
                  title={star}
                  aria-label={star}
                  aria-pressed={favorite}
                  onClick={() => prefs.toggleFavorite(p.id, model.id)}
                >
                  <Star size={15} fill={favorite ? 'currentColor' : 'none'} />
                </button>
                <ModelSwitch
                  label={`启用模型 ${model.id}`}
                  checked={model.enabled}
                  disabled={busy || (missing && !model.enabled)}
                  change={(next) =>
                    void act(() =>
                      window.lure.models.enableModel(p.id, model.id, next),
                    )
                  }
                />
                <MoreActions
                  label={`${model.id} 的更多操作`}
                  disabled={busy}
                  actions={[
                    {
                      text: preferred ? '取消默认模型' : '设为新对话默认模型',
                      icon: CheckCircle2,
                      disabled: !active && !preferred,
                      run: () => prefs.toggleDefault(p.id, model.id),
                    },
                    {
                      text: '测试模型',
                      icon: CirclePlay,
                      disabled: !active,
                      run: () => setDialog({ type: 'test', model }),
                    },
                    ...(model.manual
                      ? [
                          {
                            text: '移除手动模型',
                            icon: Trash2,
                            danger: true,
                            run: () =>
                              setDialog({ type: 'manual', remove: model }),
                          },
                        ]
                      : []),
                  ]}
                >
                  {p.kind === 'openai_compatible' && (
                    <ImageInput
                      model={model}
                      disabled={busy}
                      change={(vision) =>
                        void act(() =>
                          window.lure.models.setModelVision(
                            p.id,
                            model.id,
                            vision,
                          ),
                        )
                      }
                    />
                  )}
                </MoreActions>
              </div>
            </li>
          );
        })}
      </ul>
      {matches.length > limit && (
        <button
          className="model-link"
          type="button"
          onClick={() => setLimit(limit + pageSize)}
        >
          显示更多模型（{limit} / {matches.length}）
        </button>
      )}
      {dialog?.type === 'manual' && (
        <ManualDialog provider={p} remove={dialog.remove} close={close} />
      )}
      {dialog?.type === 'test' && (
        <ProbeDialog provider={p} model={dialog.model} close={close} />
      )}
    </section>
  );
}
