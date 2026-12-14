import { useEffect, useId, useRef, useState } from "react";
import { Check, ChevronDown, Cpu, LoaderCircle, RotateCcw } from "lucide-react";
import {
  thinkingLabels,
  type PiModel,
  type ThinkingLevel,
  type ThinkingSettings,
} from "../../lib/chat";
import { ThinkingPicker } from "./thinking-picker";

const key = (model: PiModel) => JSON.stringify([model.provider, model.id]);
type Step =
  | { kind: "models" }
  | { kind: "confirming"; target: string; name: string }
  | { kind: "thinking" };

export function ModelPicker({
  models,
  model,
  loading,
  switching,
  disabled,
  sleeping = false,
  error,
  truncated,
  thinking,
  onSelect,
  onThinking,
  onRefresh,
  onOpen,
  onOpenThinking,
}: {
  models: PiModel[];
  model: PiModel | null;
  loading: boolean;
  switching: boolean;
  disabled: boolean;
  sleeping?: boolean;
  error?: string;
  truncated?: boolean;
  thinking?: ThinkingSettings;
  onSelect: (model: PiModel) => void;
  onThinking?: (level: ThinkingLevel) => void;
  onRefresh: () => void;
  onOpen?: () => void;
  onOpenThinking?: (refresh?: boolean) => void;
}) {
  const [step, setStep] = useState<Step>();
  const [highlight, setHighlight] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const id = useId();
  const stage = step?.kind;
  const applying = switching || !!thinking?.switching;
  const blocked =
    disabled || (applying && stage !== "confirming") || (loading && !onOpen);
  const expanded = !!step && !blocked;
  const currentModel = model ? key(model) : undefined;
  const level = thinking?.level;
  const thinkingLabel =
    level && level !== "off" ? thinkingLabels[level] : undefined;
  const groups = new Map<string, PiModel[]>();
  for (const entry of models) {
    const group = groups.get(entry.provider) ?? [];
    group.push(entry);
    groups.set(entry.provider, group);
  }
  const entries = [...groups.values()].flat();
  const close = (restore = false) => {
    setStep(undefined);
    if (restore) trigger.current?.focus();
  };
  const showModels = () => {
    setHighlight(
      Math.max(
        0,
        entries.findIndex((entry) => key(entry) === currentModel),
      ),
    );
    setStep({ kind: "models" });
  };
  const show = () => {
    if (blocked || applying || expanded) return;
    showModels();
    onOpen?.();
  };
  const select = (entry?: PiModel) => {
    if (!entry || loading) return;
    const target = key(entry);
    if (target === currentModel) {
      setStep({ kind: "thinking" });
      onOpenThinking?.();
    } else {
      setStep({ kind: "confirming", target, name: entry.name || entry.id });
      onSelect(entry);
    }
  };
  useEffect(() => {
    if (blocked || sleeping) setStep(undefined);
  }, [blocked, sleeping]);
  useEffect(() => {
    if (blocked || step?.kind !== "confirming" || switching) return;
    if (step.target === currentModel) {
      setStep({ kind: "thinking" });
      onOpenThinking?.();
    } else {
      setStep({ kind: "models" });
    }
  }, [blocked, currentModel, onOpenThinking, step, switching]);
  useEffect(() => {
    if (!expanded) return;
    (stage === "models" ? list.current : dialog.current)?.focus();
  }, [expanded, stage]);
  useEffect(() => {
    if (!expanded) return;
    const outside = (event: Event) => {
      if (!root.current?.contains(event.target as Node)) setStep(undefined);
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
    };
  }, [expanded]);
  useEffect(() => {
    if (expanded && stage === "models")
      document
        .getElementById(`${id}-${highlight}`)
        ?.scrollIntoView?.({ block: "nearest" });
  }, [expanded, highlight, id, stage]);
  return (
    <div
      ref={root}
      className="chat-model-picker"
      data-chat-model-open={expanded || undefined}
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
        aria-haspopup="dialog"
        aria-expanded={expanded}
        aria-controls={expanded ? id : undefined}
        title={model ? `${model.provider} / ${model.id}` : "选择 Pi 模型"}
        className="chat-model-trigger"
        disabled={blocked || applying}
        onClick={() => (expanded ? close() : show())}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            show();
          }
        }}
      >
        {loading || applying ? (
          <LoaderCircle size={15} className="chat-model-spinner" />
        ) : (
          <Cpu size={15} />
        )}
        <span
          className="truncate"
          {...(loading || applying ? { role: "status" } : {})}
        >
          {applying
            ? "切换中…"
            : loading
              ? "加载模型…"
              : model
                ? `${model.name || model.id}${thinkingLabel ? ` · 推理 · ${thinkingLabel}` : ""}`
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
        <div
          ref={dialog}
          id={id}
          role="dialog"
          aria-label={stage === "thinking" ? "推理强度" : "选择模型"}
          className="chat-model-popover"
          tabIndex={-1}
        >
          {step.kind === "confirming" && (
            <p role="status" className="chat-model-hint">
              正在切换至 {step.name}…
            </p>
          )}
          {step.kind === "thinking" && model && (
            <ThinkingPicker
              key={currentModel}
              model={model}
              settings={thinking}
              onBack={showModels}
              onRetry={() => onOpenThinking?.(true)}
              onDone={(choice) => {
                close(true);
                if (choice) onThinking?.(choice);
              }}
            />
          )}
          {step.kind === "models" && (
            <>
              {error && (
                <p role="alert" className="chat-model-error">
                  {error}
                </p>
              )}
              {truncated && (
                <p role="status" className="chat-model-hint">
                  模型列表达到显示上限，仅显示部分模型。
                </p>
              )}
              <div
                ref={list}
                role="listbox"
                aria-label="可用模型"
                aria-busy={loading}
                aria-activedescendant={
                  entries[highlight] ? `${id}-${highlight}` : undefined
                }
                tabIndex={0}
                className="chat-model-list"
                onKeyDown={(event) => {
                  if (event.nativeEvent.isComposing) return;
                  if (
                    [
                      "ArrowDown",
                      "ArrowUp",
                      "Home",
                      "End",
                      "Enter",
                      " ",
                    ].includes(event.key)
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
                  <p className="chat-model-empty">
                    {loading ? "正在加载模型…" : "暂无可用模型"}
                  </p>
                )}
                {[...groups].map(([provider, group]) => (
                  <div key={provider} role="group" aria-label={provider}>
                    <div className="chat-model-group-title">{provider}</div>
                    {group.map((entry) => {
                      const index = entries.indexOf(entry);
                      const selected = currentModel === key(entry);
                      return (
                        <button
                          type="button"
                          role="option"
                          disabled={loading}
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
                          <span className="truncate">
                            {entry.name || entry.id}
                          </span>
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
                  disabled={loading}
                  onClick={onRefresh}
                >
                  <RotateCcw size={15} />
                  刷新模型列表
                </button>
              </div>
            </>
          )}
        </div>
      )}
      {!expanded && (error || thinking?.error) && (
        <p role="alert" className="chat-model-error">
          {thinking?.error || error}
        </p>
      )}
    </div>
  );
}
