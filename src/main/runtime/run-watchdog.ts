const IDLE_MS = 10 * 60_000;
const PING_MS = 15_000;
const LOST_MS = 30_000;
const TICK_MS = 1000;

// 一个 Worker 共用一条心跳链路。每次运行只持有自己的进度时钟。
export class RunWatchdog {
  private timer?: ReturnType<typeof setInterval>;
  private checks = new Set<() => void>();
  private lastTick = 0;
  private paused = 0;
  private heard = 0;
  private pingId?: string;

  constructor(
    private ping: (id: string) => void,
    private lost: () => void,
  ) {}

  private now() {
    // 唤醒后 IPC 可能先于定时器抵达。这些消息与下一次 tick 必须使用同一个时钟。
    const now = performance.now();
    return (
      (now - this.lastTick >= 2 * TICK_MS ? this.lastTick : now) - this.paused
    );
  }

  private tick() {
    const now = performance.now();
    const elapsed = now - this.lastTick;
    this.lastTick = now;
    // 休眠或主进程长时间阻塞时，先让积压的 IPC 回执有机会被消费。
    if (elapsed >= 2 * TICK_MS) {
      this.paused += elapsed;
      return;
    }
    const silent = this.now() - this.heard;
    if (silent >= LOST_MS && this.pingId) return this.lost();
    if (silent >= PING_MS && !this.pingId) {
      this.pingId = crypto.randomUUID();
      this.ping(this.pingId);
    }
    for (const check of this.checks) check();
  }

  pong(id: string) {
    if (id !== this.pingId) return;
    this.heard = this.now();
    this.pingId = undefined;
  }

  watch(idle?: () => void) {
    if (!this.timer) {
      this.lastTick = performance.now();
      this.heard = this.now();
      this.timer = setInterval(() => this.tick(), TICK_MS);
      this.timer.unref();
    }
    let progressAt = this.now();
    let protectedUntil = 0;
    let sequence = 0;
    let stopping = false;
    const check = () => {
      const now = this.now();
      if (!stopping && now - progressAt >= IDLE_MS && now >= protectedUntil)
        idle?.();
    };
    this.checks.add(check);
    return {
      progress: () => {
        progressAt = this.now();
      },
      activity: (next: number, toolWaitMs: number) => {
        if (next <= sequence) return;
        sequence = next;
        progressAt = this.now();
        // 显式长命令的期限只计算剩余时间，另留工具上报超时结果的余量。
        protectedUntil = progressAt + toolWaitMs + 15_000;
      },
      stopping: () => {
        stopping = true;
      },
      clear: () => {
        this.checks.delete(check);
        if (!this.checks.size) this.close();
      },
    };
  }

  close() {
    clearInterval(this.timer);
    this.timer = undefined;
    this.pingId = undefined;
    this.checks.clear();
  }
}
