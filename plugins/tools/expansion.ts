import { createContext, useContext, useState } from 'react';

// 只有对话时间线提供记忆。轨迹详情和独立工具卡片保留自己的默认展开策略。
export const Expansion = createContext<Map<string, boolean> | undefined>(
  undefined,
);
export function useExpansion(key: string, initial: boolean) {
  const memory = useContext(Expansion);
  const [value, update] = useState(() => memory?.get(key) ?? initial);
  function set(open: boolean) {
    memory?.set(key, open);
    update(open);
  }
  return [value, set] as const;
}
