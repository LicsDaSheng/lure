import type { ExecutionEnv } from '@earendil-works/pi-durable/env';
import type { Machine } from '../../shared/environment';
import {
  maxSkillTotalBytes,
  SkillFailure,
  type SkillListing,
  type SkillPolicy,
  type SkillRef,
  skillRefs,
} from '../../shared/skills';
import { discover, type Snapshot, scopeFor } from './discovery';

const ttl = 5000;
const scanTimeout = 10000;
type Scope = ReturnType<typeof scopeFor>;
type Request = 'list' | 'refresh' | { ids: ReadonlySet<string> };
type Scan = {
  controller: AbortController;
  result: Promise<Snapshot>;
  readers: number;
  fresh: boolean;
};

// 环境即使没有及时响应取消，调用者也不应一直等待。
async function until<T>(work: Promise<T>, signal: AbortSignal) {
  signal.throwIfAborted();
  let stop: (() => void) | undefined;
  const cancelled = new Promise<never>((_, reject) => {
    stop = () => reject(signal.reason);
    signal.addEventListener('abort', stop, { once: true });
  });
  try {
    return await Promise.race([work, cancelled]);
  } finally {
    if (stop) signal.removeEventListener('abort', stop);
  }
}

export class SkillCatalog {
  private cache = new Map<
    string,
    { listing: Snapshot['listing']; expires: number; machineId?: string }
  >();
  private inflight = new Map<string, Scan>();
  // 同一目标可能有比当前扫描更早开始的展开请求，断开时也要取消。
  private active = new Map<AbortController, string | undefined>();

  close(machineId?: string) {
    for (const [key, item] of this.cache)
      if (!machineId || item.machineId === machineId) this.cache.delete(key);
    for (const [controller, id] of this.active) {
      if (machineId && machineId !== id) continue;
      this.active.delete(controller);
      controller.abort();
    }
    for (const [key, scan] of this.inflight)
      if (scan.controller.signal.aborted) this.inflight.delete(key);
  }

  private start(scope: Scope, request: Request) {
    const { key } = scope;
    this.cache.delete(key);
    this.inflight.delete(key);
    if (this.active.size >= 8) throw Error('技能发现请求过多');
    const controller = new AbortController();
    this.active.set(controller, scope.machineId);
    const timer = setTimeout(
      () => controller.abort(new DOMException('技能发现超时', 'TimeoutError')),
      scanTimeout,
    ).unref();
    const ids = typeof request === 'string' ? undefined : request.ids;
    const result = until(
      discover(scope, controller.signal, ids),
      controller.signal,
    )
      .then((snapshot) => {
        controller.signal.throwIfAborted();
        if (this.inflight.get(key) === scan) {
          // 只缓存发现列表，绝不缓存用于下次发送的正文。
          this.cache.set(key, {
            listing: snapshot.listing,
            machineId: scope.machineId,
            expires: Date.now() + ttl,
          });
          if (this.cache.size > 32) {
            const oldest = this.cache.keys().next().value;
            if (oldest !== undefined) this.cache.delete(oldest);
          }
        }
        return snapshot;
      })
      .finally(() => {
        clearTimeout(timer);
        if (this.inflight.get(key) === scan) this.inflight.delete(key);
        this.active.delete(controller);
        controller.abort();
      });
    const scan: Scan = {
      controller,
      result,
      readers: 0,
      fresh: request !== 'list',
    };
    this.inflight.set(key, scan);
    return scan;
  }

  private async scan(scope: Scope, request: Request, signal?: AbortSignal) {
    signal?.throwIfAborted();
    const pending = this.inflight.get(scope.key);
    // 展开时即使有较早开始的扫描，也必须重新验证来源、优先级和内容。
    const scan =
      pending &&
      (request === 'list' || (request === 'refresh' && pending.fresh))
        ? pending
        : this.start(scope, request);
    scan.readers++;
    try {
      return await (signal ? until(scan.result, signal) : scan.result);
    } finally {
      if (!--scan.readers) {
        if (this.inflight.get(scope.key) === scan)
          this.inflight.delete(scope.key);
        scan.controller.abort();
      }
    }
  }

  async list(
    env: ExecutionEnv,
    machine: Machine | undefined,
    policy: SkillPolicy,
    signal?: AbortSignal,
    refresh = false,
  ): Promise<SkillListing> {
    try {
      signal?.throwIfAborted();
      const scope = scopeFor(env, machine, policy);
      const cached = this.cache.get(scope.key);
      if (!refresh && cached && cached.expires > Date.now())
        return structuredClone(cached.listing);
      const snapshot = await this.scan(
        scope,
        refresh ? 'refresh' : 'list',
        signal,
      );
      signal?.throwIfAborted();
      return structuredClone(snapshot.listing);
    } catch (error) {
      const reason =
        signal?.aborted ||
        (error instanceof Error && error.name === 'AbortError')
          ? '技能发现已取消'
          : error instanceof Error && error.name === 'TimeoutError'
            ? '技能发现超时'
            : '技能发现失败，请检查环境连接';
      return { status: 'failed', reason };
    }
  }

  async expand(
    env: ExecutionEnv,
    machine: Machine | undefined,
    policy: SkillPolicy,
    refs: SkillRef[],
    signal?: AbortSignal,
  ) {
    const parsed = skillRefs.safeParse(refs);
    if (!parsed.success) throw Error('技能引用无效或重复');
    const { loaded } = await this.scan(
      scopeFor(env, machine, policy),
      { ids: new Set(parsed.data.map((ref) => ref.id)) },
      signal,
    );
    signal?.throwIfAborted();
    let bytes = 0;
    return parsed.data.map(({ id, name, source }) => {
      const match = loaded.get(id);
      if (!match || match.skill.name !== name || match.skill.source !== source)
        throw Error('技能已变化或不可用，请重新选择');
      bytes += match.bytes;
      if (bytes > maxSkillTotalBytes) throw new SkillFailure('skill_budget');
      return {
        skill: { ...match.skill },
        body: match.body,
        folder: match.folder,
      };
    });
  }
}
