// 进程失联时不能依赖 Agent 再写会话库；只在应用索引保存最近一次运行的停止原因。
export const sessionStopReason = `
ALTER TABLE sessions ADD COLUMN stopReason TEXT;
`;
