import * as Switch from '@radix-ui/react-switch';
import {
  Aperture,
  Ellipsis,
  type LucideIcon,
  Search,
  Server,
  Waves,
  X,
} from 'lucide-react';
import {
  type ReactNode,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import type {
  CatalogEntry,
  ModelSnapshot,
  ProviderKind,
} from '../../../shared/models';

export type Provider = ModelSnapshot['providers'][number];
export const providerOptions = {
  openai_codex: {
    title: 'OpenAI Codex',
    icon: Aperture,
    description: '使用 ChatGPT 账号登录',
  },
  deepseek: {
    title: 'DeepSeek',
    icon: Waves,
    description: '使用 DeepSeek 官方 API Key',
  },
  openai_compatible: {
    title: 'OpenAI 兼容接口',
    icon: Server,
    description: '接入第三方服务、私有网关或本地模型',
  },
};

export function ProviderIcon({ kind }: { kind: ProviderKind }) {
  const Icon = providerOptions[kind].icon;
  return (
    <span className="provider-icon" data-kind={kind}>
      <Icon aria-hidden="true" size={21} />
    </span>
  );
}

export function ModelSwitch({
  label,
  checked,
  disabled,
  change,
}: {
  label: string;
  checked: boolean;
  disabled: boolean;
  change: (value: boolean) => void;
}) {
  return (
    <Switch.Root
      aria-label={label}
      checked={checked}
      disabled={disabled}
      onCheckedChange={change}
    >
      <Switch.Thumb />
    </Switch.Root>
  );
}

export function MoreActions({
  label,
  actions,
  disabled,
  children,
}: {
  label: string;
  children?: ReactNode;
  actions: {
    text: string;
    icon: LucideIcon;
    run: () => void;
    danger?: boolean;
    disabled?: boolean;
  }[];
  disabled: boolean;
}) {
  const id = useId();
  return (
    <>
      <button
        type="button"
        className="model-icon-button"
        popoverTarget={id}
        aria-label={label}
        title="更多操作"
        disabled={disabled}
      >
        <Ellipsis size={18} />
      </button>
      <div className="model-menu" popover="auto" id={id}>
        {children}
        {actions.map(
          ({ text, icon: Icon, run, danger, disabled: inactive }) => (
            <button
              key={text}
              type="button"
              data-danger={danger}
              disabled={disabled || inactive}
              onClick={(event) => {
                event.currentTarget.parentElement?.hidePopover?.();
                run();
              }}
            >
              <Icon size={15} aria-hidden="true" />
              {text}
            </button>
          ),
        )}
      </div>
    </>
  );
}

export function ModelDialog({
  title,
  children,
  close,
  dirty,
  busy,
  primary,
  submit,
  cancel = '取消',
  danger,
  error,
}: {
  title: string;
  children: ReactNode;
  close: () => void;
  dirty?: boolean;
  busy?: boolean;
  primary?: string;
  submit?: () => void;
  cancel?: string;
  danger?: boolean;
  error?: string;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [discard, setDiscard] = useState(false);
  useLayoutEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (dialog.showModal) dialog.showModal();
    else dialog.open = true;
    return () => dialog.close?.();
  }, []);
  useLayoutEffect(() => {
    ref.current
      ?.querySelector<HTMLElement>(
        discard
          ? '.model-discard button'
          : '.model-dialog-body :is(input:not([disabled]), textarea, button)',
      )
      ?.focus();
  }, [discard]);
  function dismiss() {
    if (busy) return;
    if (discard) setDiscard(false);
    else if (dirty) setDiscard(true);
    else close();
  }
  return (
    <dialog
      className="model-dialog"
      ref={ref}
      aria-label={discard ? '放弃修改？' : title}
      onCancel={(event) => {
        event.preventDefault();
        dismiss();
      }}
    >
      <header>
        <h2>{discard ? '放弃修改？' : title}</h2>
        <button
          type="button"
          className="model-icon-button"
          aria-label="关闭"
          disabled={busy}
          onClick={dismiss}
        >
          <X size={18} />
        </button>
      </header>
      {discard && (
        <div className="model-discard">
          <p>尚未保存的内容将丢失。</p>
          <footer>
            <button type="button" className="model-button" onClick={dismiss}>
              继续编辑
            </button>
            <button
              type="button"
              className="model-button model-danger"
              onClick={close}
            >
              放弃修改
            </button>
          </footer>
        </div>
      )}
      <form
        hidden={discard}
        onSubmit={(event) => {
          event.preventDefault();
          if (!busy && !discard) submit?.();
        }}
      >
        <div className="model-dialog-body">{children}</div>
        {error && (
          <p className="model-dialog-error" role="alert">
            {error}
          </p>
        )}
        <footer>
          <button
            type="button"
            className="model-button"
            disabled={busy}
            onClick={dismiss}
          >
            {cancel}
          </button>
          {primary && (
            <button
              type="submit"
              disabled={busy || !submit}
              className={`model-button ${danger ? 'model-danger' : 'model-primary'}`}
            >
              {primary}
            </button>
          )}
        </footer>
      </form>
    </dialog>
  );
}

export function ModelSearch({
  query,
  change,
}: {
  query: string;
  change: (text: string) => void;
}) {
  return (
    <label className="catalog-search">
      <Search size={15} aria-hidden="true" />
      <input
        type="search"
        aria-label="搜索模型"
        placeholder="搜索模型名称或 ID"
        value={query}
        spellCheck={false}
        onChange={(event) => change(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') event.preventDefault();
        }}
      />
    </label>
  );
}

export function matchesModel(model: CatalogEntry, query: string) {
  const term = query.trim().toLowerCase();
  return (
    !term ||
    model.name.toLowerCase().includes(term) ||
    model.id.toLowerCase().includes(term)
  );
}

export function ModelName({ model }: { model: CatalogEntry }) {
  return (
    <span className="catalog-name">
      <strong>{model.name}</strong>
      {model.name !== model.id && <span>{model.id}</span>}
    </span>
  );
}

export function modelError(error: unknown) {
  if (error instanceof Error) {
    if (error.message === 'invalid')
      return '请检查地址、密钥和模型 ID 后重试。';
    if (error.message === 'busy') return '操作正在进行，请稍候。';
    if (error.message === 'storage')
      return '无法读取或安全保存凭据，请检查系统密钥存储。';
  }
  return '操作失败，请稍后重试。';
}
