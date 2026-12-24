import { BACKGROUND_CONTEXT as ctx } from '@earendil-works/chord/context';
import {
  type ConversationView,
  type Harness,
  type LiveState,
  ROOT_CONVERSATION_ID as root,
  type UsageState,
  type WatchHandle,
} from '@earendil-works/pi-durable';
import type { AgentInfo } from '../../plugins/subagents/contract';
import {
  Agents,
  type Member,
  summary,
  type Team,
} from '../../plugins/subagents/registry';
import type { ChatProgress } from '../shared/chat';
import type { RunActivity } from './activity';
import type { QueueHandler } from './chat';

// 一个写入者贯穿主对话、子对话和回报触发的新轮次。只读打开不创建运行时。
export class SessionRuntime {
  private views = new Map<number, WatchHandle<ConversationView>>();
  private registry?: WatchHandle<Readonly<Team>>;
  private members: Member[] = [];
  private timer?: ReturnType<typeof setTimeout>;
  private closed = false;
  private accepting = true;
  private commands = new Set<Promise<void>>();
  private partial = '';
  private mainIdle = true;
  private revision = 0;
  constructor(
    private harness: Harness,
    private publish?: (frame: ChatProgress) => void,
    private activity?: RunActivity,
  ) {}
  mainProgress(frame: ChatProgress, idle: boolean) {
    this.partial = frame.partial;
    const changed = this.mainIdle !== idle;
    this.mainIdle = idle;
    this.publish?.(
      this.members.length && changed ? { ...frame, mainIdle: idle } : frame,
    );
  }
  async start() {
    // 先挂载空注册表，首个 spawn 也能被观察到；没有成员时不发布协作帧。
    await this.harness.commit(async (tx) => {
      await tx.doc(Agents, root);
    }, ctx);
    this.registry = await this.harness.watchDoc(Agents, root, ctx);
    if (!this.registry) return;
    await this.follow(this.registry.value);
    this.registry.start(async (call) => {
      if (call.kind === 'value') await this.follow(call.value);
    });
  }
  private async follow(team: Readonly<Team>) {
    this.members = team.members;
    for (const row of team.members) {
      if (this.closed || this.views.has(row.id)) continue;
      const child = await this.harness.conversation(row.id, ctx);
      const watch = await child?.watch(ctx, { min: 1, max: 2 });
      if (!watch) continue;
      if (this.closed) {
        await watch.stop();
        return;
      }
      this.views.set(row.id, watch);
      watch.start(async (call) => {
        if (call.kind !== 'value' || this.closed) return;
        const live = call.value.docs['pi.live'] as LiveState | undefined;
        if (live?.run) this.activity?.observe(live, row.id);
        this.schedule();
      });
    }
    this.schedule();
  }
  private schedule() {
    if (this.timer || this.closed || !this.members.length) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      const agents: AgentInfo[] = [];
      for (const row of this.members) {
        const view = this.views.get(row.id)?.value;
        if (view)
          agents.push(
            summary(
              row,
              view.entries.at(-1)?.id ?? 0,
              view.docs['pi.live'] as LiveState | undefined,
              view.docs['pi.usage'] as UsageState | undefined,
            ),
          );
      }
      this.publish?.({
        partial: this.partial,
        mainIdle: this.mainIdle,
        agents,
      });
    }, 35);
  }
  bind(handle: QueueHandler): QueueHandler {
    return async (operation, skillPolicy) => {
      if (!this.accepting) throw Error('任务已结束');
      this.revision++;
      const command = handle(operation, skillPolicy);
      this.commands.add(command);
      try {
        await command;
      } finally {
        this.commands.delete(command);
        this.revision++;
      }
    };
  }
  async drain() {
    // 普通 waitForIdle 跳过后台任务。逐批等待已提交的任务，回报可以在同一提交创建新的主轮次。
    for (;;) {
      const revision = this.revision;
      const { tasks, submissions } = await this.harness.inspect(ctx);
      // 检查快照期间刚好完成的追加投递也必须计入下一次排空。
      if (revision !== this.revision) continue;
      if (this.commands.size) {
        await Promise.allSettled(this.commands);
        continue;
      }
      if (!tasks.length) {
        if (submissions.length) throw Error('仍有未结算的消息');
        this.accepting = false;
        return;
      }
      if (tasks.some((task) => task.state.kind === 'blocked'))
        throw Error('任务定义不可用');
      await Promise.all(
        tasks.map(({ record }) => this.harness.waitForTask(record.id, ctx)),
      );
    }
  }
  async close() {
    this.accepting = false;
    this.closed = true;
    clearTimeout(this.timer);
    await this.registry?.stop();
    await Promise.all([...this.views.values()].map((view) => view.stop()));
  }
}

// 后续消息可能属于已经完成的 Anchor，逐个检查，不能假定只剩根对话持有任务。
export async function stopAll(harness: Harness) {
  const main = await harness.conversation(root, ctx);
  await main?.abort(ctx, { background: true });
  const team = await harness.snapshot(Agents, root, ctx);
  if (!team) return;
  for (const row of team.members) {
    const child = await harness.conversation(row.id, ctx);
    await child?.abort(ctx, { background: true });
  }
}
