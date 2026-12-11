import { useEffect, useId, useRef, useState } from "react";
import { Check, ChevronDown, Cpu, LoaderCircle, RotateCcw } from "lucide-react";
import type { PiModel } from "../../lib/chat";
const key = (model: PiModel) => JSON.stringify([model.provider, model.id]);
export function ModelPicker({
  models,
  model,
  loading,
  switching,
  disabled,
  error,
  onSelect,
  onRefresh,
  loadOnOpen = false,
}: {
  models: PiModel[];
  model: PiModel | null;
  loading: boolean;
  switching: boolean;
  disabled: boolean;
  error?: string;
  onSelect: (model: PiModel) => void;
  onRefresh: () => void;
  loadOnOpen?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [highlight, setHighlight] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const id = useId();
  const blocked = disabled || switching || (loading && !loadOnOpen);
  const expanded = open && !blocked;
  const groups = new Map<string, PiModel[]>();
  for (const entry of models) {
    const group = groups.get(entry.provider) ?? [];
    group.push(entry);
    groups.set(entry.provider, group);
  }
  const entries = [...groups.values()].flat();
  const close = (restore = false) => {
    setOpen(false);
    if (restore) trigger.current?.focus();
  };
  const show = () => {
    if (blocked) return;
    setHighlight(
      Math.max(
        0,
        entries.findIndex((entry) => model && key(entry) === key(model)),
      ),
    );
    setOpen(true);
    if (loadOnOpen && !models.length && !loading) onRefresh();
  };
  const select = (entry: PiModel) => {
    close(true);
    onSelect(entry);
  };
  useEffect(() => {
    if (blocked) setOpen(false);
  }, [blocked]);
  useEffect(() => {
    if (!expanded) return;
    list.current?.focus();
    const outside = (event: Event) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
    };
  }, [expanded]);
  useEffect(() => {
    if (expanded)
      document
        .getElementById(`${id}-${highlight}`)
        ?.scrollIntoView?.({ block: "nearest" });
  }, [expanded, highlight, id]);
  return (
    <div
      ref={root}
      className="chat-model-picker"
      onKeyDown={(event) => {
        if (expanded && event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          close(true);
        }
      }}
    >
      <button
        ref={trigger}
        type="button"
        aria-label="对话模型"
        aria-haspopup="listbox"
        aria-expanded={expanded}
        aria-controls={expanded ? id : undefined}
        title={model ? `${model.provider} / ${model.id}` : "选择 Pi 模型"}
        className="chat-model-trigger"
        disabled={blocked}
        onClick={() => (expanded ? close() : show())}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            show();
          }
        }}
      >
        {loading || switching ? (
          <LoaderCircle size={15} className="chat-model-spinner" />
        ) : (
          <Cpu size={15} />
        )}
        <span
          className="truncate"
          {...(loading || switching ? { role: "status" } : {})}
        >
          {switching
            ? "切换中…"
            : loading
              ? "加载模型…"
              : model
                ? model.name || model.id
                : "未设置模型"}
        </span>
        <ChevronDown
          size={13}
          className={
            expanded ? "chat-model-chevron is-open" : "chat-model-chevron"
          }
        />
      </button>
      {expanded && (
        <div className="chat-model-popover">
          {error && (
            <p role="alert" className="chat-model-error">
              {error}
            </p>
          )}
          <div
            ref={list}
            id={id}
            role="listbox"
            aria-label="可用模型"
            aria-activedescendant={
              entries[highlight] ? `${id}-${highlight}` : undefined
            }
            tabIndex={0}
            className="chat-model-list"
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return;
              if (
                ["ArrowDown", "ArrowUp", "Home", "End", "Enter", " "].includes(
                  event.key,
                )
              ) {
                event.preventDefault();
                event.stopPropagation();
                if (!entries.length) return;
                if (event.key === "Enter" || event.key === " ")
                  select(entries[highlight]);
                else
                  setHighlight((index) =>
                    event.key === "Home"
                      ? 0
                      : event.key === "End"
                        ? entries.length - 1
                        : (index +
                            (event.key === "ArrowDown" ? 1 : -1) +
                            entries.length) %
                          entries.length,
                  );
              }
            }}
          >
            {!entries.length && (
              <p className="chat-model-empty">暂无可用模型</p>
            )}
            {[...groups].map(([provider, group]) => (
              <div key={provider} role="group" aria-label={provider}>
                <div className="chat-model-group-title">{provider}</div>
                {group.map((entry) => {
                  const index = entries.indexOf(entry);
                  const selected = !!model && key(entry) === key(model);
                  return (
                    <button
                      type="button"
                      role="option"
                      aria-selected={selected}
                      tabIndex={-1}
                      id={`${id}-${index}`}
                      key={key(entry)}
                      title={`${entry.provider} / ${entry.id}`}
                      className={`chat-model-option${selected ? " is-selected" : ""}${index === highlight ? " is-highlighted" : ""}`}
                      onMouseMove={() => {
                        setHighlight(index);
                        list.current?.focus();
                      }}
                      onClick={() => select(entry)}
                    >
                      <Cpu size={17} />
                      <span className="truncate">{entry.name || entry.id}</span>
                      {selected && (
                        <Check size={16} className="chat-model-check" />
                      )}
                    </button>
                  );
                })}
              </div>
            ))}
          </div>
          <div className="chat-model-footer">
            <button
              type="button"
              className="chat-model-refresh"
              onClick={onRefresh}
            >
              <RotateCcw size={15} />
              刷新模型列表
            </button>
          </div>
        </div>
      )}
      {error && !expanded && (
        <p role="alert" className="chat-model-error">
          {error}
        </p>
      )}
    </div>
  );
}
