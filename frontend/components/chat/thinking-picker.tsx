import { useId, useState, type CSSProperties } from "react";
import { ChevronLeft, RotateCcw } from "lucide-react";
import {
  thinkingLabels,
  type PiModel,
  type ThinkingLevel,
  type ThinkingSettings,
} from "../../lib/chat";
import { Button } from "../ui/button";

export function ThinkingPicker({
  model,
  settings,
  onBack,
  onRetry,
  onDone,
}: {
  model: PiModel;
  settings?: ThinkingSettings;
  onBack: () => void;
  onRetry: () => void;
  onDone: (level?: ThinkingLevel) => void;
}) {
  const id = useId();
  const [draft, setDraft] = useState<ThinkingLevel>();
  const levels = settings?.levels ?? [];
  const current = settings?.level;
  const choice = draft && levels.includes(draft) ? draft : undefined;
  const selected = choice ?? current;
  const selectedIndex = selected ? levels.indexOf(selected) : -1;
  const index = Math.max(0, selectedIndex);
  const label = selectedIndex < 0 ? "未确认" : thinkingLabels[levels[index]];
  const loading = !!settings?.loading;

  return (
    <div className="chat-thinking-picker">
      <div className="chat-thinking-heading">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          aria-label="返回模型选择"
          onClick={onBack}
        >
          <ChevronLeft />
          模型
        </Button>
        <span className="truncate" title={`${model.provider} / ${model.id}`}>
          {model.name || model.id}
        </span>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label="恢复当前档位"
          title="恢复当前档位"
          disabled={!choice || choice === current}
          onClick={() => setDraft(undefined)}
        >
          <RotateCcw />
        </Button>
      </div>
      {settings?.error && (
        <p role="alert" className="chat-model-error">
          {settings.error}
        </p>
      )}
      {levels.length > 1 ? (
        <div className="chat-thinking-control">
          <label htmlFor={id}>推理强度</label>
          <span className="chat-thinking-level">{label}</span>
          <div
            className="chat-thinking-slider"
            style={
              {
                "--thinking-progress": `${(index / (levels.length - 1)) * 100}%`,
              } as CSSProperties
            }
          >
            <div className="chat-thinking-points" aria-hidden="true">
              {levels.map((level, position) => (
                <span key={level} data-filled={position <= index} />
              ))}
            </div>
            <input
              id={id}
              className="chat-thinking-range"
              type="range"
              min={0}
              max={levels.length - 1}
              step={1}
              value={index}
              aria-valuetext={label}
              disabled={loading}
              onChange={(event) =>
                setDraft(levels[event.currentTarget.valueAsNumber])
              }
            />
          </div>
        </div>
      ) : (
        <p className="chat-model-hint" role={loading ? "status" : undefined}>
          {loading
            ? "正在查询推理强度…"
            : levels.length === 1
              ? `推理强度：${thinkingLabels[levels[0]]}（不可切换）`
              : "未取得可用推理强度"}
        </p>
      )}
      <div className="chat-thinking-actions">
        {settings?.error && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={loading}
            onClick={onRetry}
          >
            重新查询
          </Button>
        )}
        <Button
          type="button"
          size="sm"
          onClick={() =>
            onDone(
              !loading && levels.length > 1 && choice !== current
                ? choice
                : undefined,
            )
          }
        >
          完成
        </Button>
      </div>
    </div>
  );
}
