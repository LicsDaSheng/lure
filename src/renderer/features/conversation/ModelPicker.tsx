import * as Switch from '@radix-ui/react-switch';
import { Check, ChevronDown, ChevronRight, Star, Zap } from 'lucide-react';
import {
  type CSSProperties,
  type KeyboardEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  type ChatChoice,
  levelsFor,
  supportsFastMode,
  supportsImages,
  type Thinking,
  type ThinkingCatalog,
} from '../../../shared/chat';
import { gatewayVision, type ModelSnapshot } from '../../../shared/models';
import { canUseModel } from '../models/model-preferences';

const labels: Record<Thinking, string> = {
  off: '关闭',
  minimal: '最低',
  low: '低',
  medium: '中',
  high: '高',
  xhigh: '极高',
  max: '最高',
};

type MatchesModel = (providerId: string, modelId: string) => boolean;

export function modelGroups(
  snapshot?: ModelSnapshot,
  catalog?: ThinkingCatalog,
  isFavorite?: MatchesModel,
) {
  return (snapshot?.providers ?? []).flatMap((provider) => {
    const models = provider.models
      .filter((m) => canUseModel(provider, m))
      .map((m) => ({
        providerId: provider.id,
        modelId: m.id,
        favorite: !!isFavorite?.(provider.id, m.id),
        kind: provider.kind,
        label: `${provider.name} · ${m.id}`,
        levels: catalog ? levelsFor(catalog, provider.kind, m.id) : [],
        fast: !!catalog && supportsFastMode(catalog, provider.kind, m.id),
        vision:
          catalog &&
          supportsImages(catalog, provider.kind, m.id, gatewayVision(m)),
      }))
      .sort((a, b) => Number(b.favorite) - Number(a.favorite));
    return models.length
      ? [{ id: provider.id, name: provider.name, models }]
      : [];
  });
}

type Groups = ReturnType<typeof modelGroups>;
type Model = Groups[number]['models'][number];

// 按最长一栏预留高度，避免切换供应商或悬停模型时菜单在指针下跳动。
function panelRows(groups: Groups) {
  let rows = groups.length;
  for (const group of groups) {
    rows = Math.max(rows, group.models.length);
    for (const model of group.models) {
      rows = Math.max(rows, model.levels.length + (model.fast ? 2 : 0));
    }
  }
  return rows;
}

function defaultThinking(levels: Thinking[]) {
  if (levels.includes('medium')) return 'medium';
  return levels[Math.floor(levels.length / 2)] ?? 'off';
}

export function defaultChoice(
  groups: Groups,
  isDefault: MatchesModel,
): ChatChoice | undefined {
  for (const group of groups) {
    const model = group.models.find((item) =>
      isDefault(group.id, item.modelId),
    );
    if (model?.levels.length) {
      return {
        providerId: group.id,
        modelId: model.modelId,
        thinking: defaultThinking(model.levels),
      };
    }
  }
}

type PickerProps = {
  groups: Groups;
  choice?: ChatChoice;
  recovery: boolean;
  change: (choice: ChatChoice) => void;
};

export function ModelPicker({
  id,
  disabled,
  selected,
  ...props
}: PickerProps & {
  id: string;
  disabled: boolean;
  selected?: Model;
}) {
  const [open, setOpen] = useState(false);
  const { choice, groups } = props;
  const rows = useMemo(() => panelRows(groups), [groups]);
  const levels = selected?.levels ?? [];
  const strength =
    choice && levels.length > 1 && levels.includes(choice.thinking)
      ? ` · ${labels[choice.thinking]}`
      : '';
  const label = selected ? selected.label + strength : '选择模型';
  const fast = selected?.fast && choice?.fastMode;
  return (
    <>
      <button
        className="chat-model"
        type="button"
        aria-label="模型"
        aria-description={label + (fast ? ' · 快速模式 1.5×' : '')}
        title={label}
        popoverTarget={id}
        aria-haspopup="dialog"
        disabled={disabled}
      >
        <span>{label}</span>
        {fast && (
          <strong>
            <Zap size={13} fill="currentColor" aria-hidden="true" />
            1.5×
          </strong>
        )}
        <ChevronDown size={13} aria-hidden="true" />
      </button>
      <div
        id={id}
        popover="auto"
        role="dialog"
        className="model-popover"
        style={{ '--picker-rows': rows } as CSSProperties}
        aria-label="选择模型"
        onKeyDown={navigate}
        onToggle={(event) => setOpen(event.newState === 'open')}
      >
        {open && !disabled && <PickerColumns {...props} />}
      </div>
    </>
  );
}

function navigate(event: KeyboardEvent<HTMLDivElement>) {
  const target = event.target as HTMLButtonElement;
  const column = target.closest('.model-column');
  if (!column) return;
  const buttons = Array.from(
    column.querySelectorAll<HTMLButtonElement>('button:enabled'),
  );
  const index = buttons.indexOf(target);
  let next: HTMLButtonElement | null | undefined;
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    const step = event.key === 'ArrowDown' ? 1 : -1;
    next = buttons[(index + step + buttons.length) % buttons.length];
  } else if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
    const sibling =
      event.key === 'ArrowRight'
        ? column.nextElementSibling
        : column.previousElementSibling;
    next =
      sibling?.querySelector<HTMLButtonElement>('button[data-preview=true]') ??
      sibling?.querySelector<HTMLButtonElement>('button[aria-pressed=true]') ??
      sibling?.querySelector<HTMLButtonElement>('button:enabled');
  } else return;
  event.preventDefault();
  next?.focus();
}

function PickerColumns({ groups, choice, recovery, change }: PickerProps) {
  const panel = useRef<HTMLDivElement>(null);
  const timer = useRef<number>(undefined);
  const [path, setPath] = useState<
    { providerId: string; modelId?: string } | undefined
  >(choice);
  const group =
    groups.find((item) => item.id === path?.providerId) ?? groups[0];
  const model = group?.models.find(
    (item) =>
      item.providerId === path?.providerId && item.modelId === path.modelId,
  );
  const levels = model?.levels ?? [];
  const current =
    model &&
    model.providerId === choice?.providerId &&
    model.modelId === choice.modelId
      ? choice
      : undefined;

  useLayoutEffect(() => {
    const root = panel.current;
    root?.querySelector<HTMLButtonElement>('[data-preview=true]')?.focus();
    for (const row of root?.querySelectorAll(
      '[data-preview=true], [aria-pressed=true]',
    ) ?? []) {
      row.scrollIntoView?.({ block: 'nearest' });
    }
    return () => window.clearTimeout(timer.current);
  }, []);

  // 悬停和键盘移动只改变浏览路径，只有点击才提交到对话。
  function preview(providerId: string, modelId?: string) {
    const show = () => {
      window.clearTimeout(timer.current);
      setPath({
        providerId,
        modelId:
          modelId ??
          (choice?.providerId === providerId ? choice.modelId : undefined),
      });
    };
    return {
      onFocus: show,
      onPointerEnter: () => {
        window.clearTimeout(timer.current);
        timer.current = window.setTimeout(show, 150);
      },
      onPointerLeave: () => window.clearTimeout(timer.current),
      onClick: show,
    };
  }

  function select(
    item: Model,
    patch: Partial<Pick<ChatChoice, 'thinking' | 'fastMode'>> = {},
  ) {
    const { providerId, modelId, levels: supported } = item;
    const same =
      choice?.providerId === providerId && choice.modelId === modelId;
    const thinking =
      same && supported.includes(choice.thinking)
        ? choice.thinking
        : defaultThinking(supported);
    setPath({ providerId, modelId });
    change({
      providerId,
      modelId,
      thinking,
      ...(same && choice.fastMode && item.fast && { fastMode: true }),
      ...patch,
    });
  }

  return (
    <div className="model-columns" ref={panel}>
      <div className="model-column">
        <h3>模型提供商</h3>
        {groups.map((item) => (
          <button
            key={item.id}
            type="button"
            title={item.name}
            data-preview={group?.id === item.id}
            aria-pressed={choice?.providerId === item.id}
            {...preview(item.id)}
          >
            <span>{item.name}</span>
            <ChevronRight size={14} aria-hidden="true" />
          </button>
        ))}
      </div>
      <div className="model-column" key={group?.id}>
        <h3>模型</h3>
        {group?.models.map((item) => (
          <button
            key={item.modelId}
            type="button"
            title={item.modelId}
            data-preview={model === item}
            aria-pressed={
              choice?.providerId === item.providerId &&
              choice.modelId === item.modelId
            }
            {...preview(item.providerId, item.modelId)}
            onClick={() => select(item)}
          >
            <span>{item.modelId}</span>
            {item.favorite && (
              <Star
                size={12}
                className="mr-auto"
                fill="currentColor"
                aria-hidden="true"
              />
            )}
            {(item.levels.length > 1 || item.fast) && (
              <ChevronRight size={14} aria-hidden="true" />
            )}
          </button>
        ))}
      </div>
      {model && (levels.length > 1 || model.fast) && (
        <div className="model-column" key={`params-${model.modelId}`}>
          {levels.length > 1 && (
            <>
              <h3>思考强度</h3>
              {levels.map((thinking) => (
                <button
                  key={thinking}
                  type="button"
                  aria-pressed={current?.thinking === thinking}
                  onClick={() => select(model, { thinking })}
                >
                  {labels[thinking]}
                  {current?.thinking === thinking && (
                    <Check size={15} aria-hidden="true" />
                  )}
                </button>
              ))}
            </>
          )}
          {model.fast && (
            <>
              <h3>快速模式</h3>
              <div
                className="model-speed"
                title="Codex 快速模式（最高 1.5×），开启后会消耗更多额度"
              >
                <Zap size={14} aria-hidden="true" />
                1.5×
                <Switch.Root
                  aria-label="快速模式"
                  disabled={recovery}
                  checked={!!current?.fastMode}
                  onCheckedChange={(fastMode) => select(model, { fastMode })}
                >
                  <Switch.Thumb />
                </Switch.Root>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
