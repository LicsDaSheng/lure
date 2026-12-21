import type { LiveState } from '@earendil-works/pi-durable';
import { NodeExecutionEnv } from '@earendil-works/pi-durable/env/node';

// 每次发送/恢复独立跟踪；不把 inbox、心跳、重复快照当作执行进展。
export class RunActivity {
  private previous = new Map<number, string>();
  private sequence = 0;
  private shells = new Set<{ deadline: number }>();

  constructor(
    private publish: (sequence: number, toolWaitMs: number) => void,
  ) {}

  observe(live: LiveState, id = 1) {
    const key = JSON.stringify([
      live.run?.taskId,
      live.run?.turns,
      live.generation?.attempt,
      live.compactions?.map(({ taskId, attempt }) => [taskId, attempt]),
      live.generation?.message?.content,
      live.nestedTools?.map((tool) => [
        tool.parentTaskId,
        tool.taskId,
        tool.status,
        tool.summary?.isError,
        tool.output?.length,
        tool.output?.slice(-256),
        tool.droppedBytes,
        tool.droppedLines,
      ]),
      live.tools?.map((tool) => [
        tool.taskId,
        tool.callId,
        tool.status,
        tool.output,
        tool.droppedBytes,
        tool.droppedLines,
      ]),
    ]);
    if (this.previous.get(id) === key) return;
    this.previous.set(id, key);
    this.advance();
  }

  // 从实际执行开始计算，不从参数生成或排队开始。并行命令提前结束时立即撤销保护。
  shell(timeout: number | undefined) {
    const shell = { deadline: performance.now() + (timeout ?? 0) * 1000 };
    this.shells.add(shell);
    this.advance();
    return () => {
      this.shells.delete(shell);
      this.advance();
    };
  }

  private advance() {
    const now = performance.now();
    let remaining = 0;
    for (const { deadline } of this.shells)
      remaining = Math.max(remaining, deadline - now);
    this.publish(++this.sequence, Math.ceil(remaining));
  }
}

export class ProjectEnv extends NodeExecutionEnv {
  constructor(
    cwd: string,
    private activity?: RunActivity,
  ) {
    super({
      cwd,
      shellPath: process.platform === 'win32' ? undefined : process.env.SHELL,
    });
  }

  override async exec(...args: Parameters<NodeExecutionEnv['exec']>) {
    const done = this.activity?.shell(args[1]?.timeout);
    try {
      return await super.exec(...args);
    } finally {
      done?.();
    }
  }
}
