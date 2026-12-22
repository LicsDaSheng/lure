import { FolderTree, NotebookText, PanelRightClose } from 'lucide-react';
import {
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';

const panels = [
  ['files', '文件', FolderTree],
  ['notes', '笔记', NotebookText],
] as const;
export type Panel = (typeof panels)[number][0];
const key = 'lure.tools';
const limit = (width: number) =>
  Math.max(280, Math.min(560, Math.round(width)));
function preferences(): { panel: Panel; open: boolean; width: number } {
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? '{}');
    return {
      panel: panels.find(([name]) => name === saved.panel)?.[0] ?? 'files',
      open: saved.panel !== 'trace' && saved.open === true,
      width: Number.isFinite(saved.width) ? limit(saved.width) : 320,
    };
  } catch {
    return { panel: 'files', open: false, width: 320 };
  }
}
export function useTools() {
  const [prefs, set] = useState(preferences);
  useEffect(() => {
    try {
      localStorage.setItem(key, JSON.stringify(prefs));
    } catch {
      /* 布局存储不可用时仅保留本次设置。 */
    }
  }, [prefs]);
  const show = useCallback(
    (panel?: Panel) =>
      set((p) => ({ ...p, panel: panel ?? p.panel, open: !!panel })),
    [],
  );
  const resize = (width: number) => set((p) => ({ ...p, width: limit(width) }));
  return { ...prefs, show, resize };
}
export type Tools = ReturnType<typeof useTools>;

export function RightSidebar({
  tools,
  choose,
  children,
}: {
  tools: Tools;
  choose: (panel: Panel) => void;
  children: ReactNode;
}) {
  const grip = useRef({ start: 0, width: 0 });
  return (
    <aside
      className="right-sidebar"
      id="right-sidebar"
      aria-label="工作区工具"
      hidden={!tools.open}
    >
      <header className="right-heading">
        <div
          role="tablist"
          aria-label="工具面板"
          className="tool-switches"
          onKeyDown={(e) => {
            const index = panels.findIndex(([id]) => id === tools.panel);
            const next = (
              {
                ArrowRight: (index + 1) % panels.length,
                ArrowLeft: (index + panels.length - 1) % panels.length,
                Home: 0,
                End: panels.length - 1,
              } as Record<string, number>
            )[e.key];
            if (next === undefined) return;
            e.preventDefault();
            const tab =
              e.currentTarget.querySelectorAll<HTMLButtonElement>('[role=tab]')[
                next
              ];
            tab?.focus();
            tab?.click();
          }}
        >
          {panels.map(([id, label, Icon]) => (
            <button
              type="button"
              key={id}
              id={`${id}-tab`}
              role="tab"
              aria-selected={tools.panel === id}
              aria-controls={`${id}-panel`}
              tabIndex={tools.panel === id ? 0 : -1}
              onClick={() => choose(id)}
            >
              <Icon size={15} aria-hidden="true" />
              {label}
            </button>
          ))}
        </div>
        <button
          type="button"
          className="workbench-icon"
          title="收起右侧栏"
          aria-label="收起右侧栏"
          onClick={() => tools.show()}
        >
          <PanelRightClose size={17} />
        </button>
      </header>
      {children}
      <button
        type="button"
        className="tools-resize"
        aria-label="调整右侧栏宽度"
        title="拖动调整宽度，双击恢复默认"
        onDoubleClick={() => tools.resize(320)}
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          grip.current = { start: e.clientX, width: tools.width };
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => {
          if (e.currentTarget.hasPointerCapture(e.pointerId))
            tools.resize(grip.current.width + grip.current.start - e.clientX);
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
            e.preventDefault();
            tools.resize(tools.width + (e.key === 'ArrowLeft' ? 10 : -10));
          }
        }}
      />
    </aside>
  );
}
