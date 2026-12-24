import { createContext, useContext, useState } from 'react';

// 只有对话时间线提供记忆。轨迹详情和独立工具卡片保留自己的默认展开策略。
export const Expansion = createContext<Map<string, boolean> | undefined>(
  undefined,
);
export function useExpansion(key: string, initial: boolean) {
  const memory = useContext(Expansion);
  // 默认值可随运行阶段改变。用户手动开合后，以当前记录自己的选择为准。
  const [choice, update] = useState<{ key: string; open: boolean }>();
  const value =
    choice?.key === key ? choice.open : (memory?.get(key) ?? initial);
  function set(open: boolean) {
    memory?.set(key, open);
    update({ key, open });
  }
  return [value, set] as const;
}
