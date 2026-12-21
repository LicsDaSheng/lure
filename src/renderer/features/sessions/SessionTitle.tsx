import type { MouseEvent } from 'react';

// 只在进入对话行时测量，按当前栏宽和图标实际占用的空间决定滚动距离。
export function measureSessionTitle(event: MouseEvent<HTMLButtonElement>) {
  const label =
    event.currentTarget.querySelector<HTMLElement>('.session-label');
  if (!label) return;
  const distance = label.scrollWidth - label.clientWidth;
  label.toggleAttribute('data-overflow', distance > 0);
  label.style.setProperty('--title-distance', String(distance));
}

export function SessionTitle({ children }: { children: string }) {
  return (
    <span className="session-label">
      <span>{children}</span>
    </span>
  );
}
