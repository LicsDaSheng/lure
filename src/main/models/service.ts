import type { ChatProvider } from '../../shared/chat';
import type {
  CatalogEntry,
  DiscoverProvider,
  DiscoveryResult,
  LoginState,
  ModelSnapshot,
  ModelUsage,
  OAuthCredential,
  ProviderKind,
  RefreshState,
  SaveProvider,
} from '../../shared/models';
import {
  gatewayVision,
  manualModelIds,
  oauthCredential,
  saveProvider,
  selectedModelIds,
} from '../../shared/models';
import {
  authUrl,
  deepSeekUrl,
  ModelFailure,
  normalizeEndpoint,
  validateCallback,
} from './discovery';
import type { ModelRepository, StoredCredential } from './repository';
import type { readUsage } from './usage';

export type LoginInteraction = {
  id: string;
  signal: AbortSignal;
  browser: (url: string) => void;
  manual: () => void;
};
interface Dependencies {
  vault: { seal(value: string): Uint8Array; open(value: Uint8Array): string };
  discover(
    baseUrl: string,
    key: string,
    compatible: boolean,
    signal: AbortSignal,
  ): Promise<CatalogEntry[]>;
  usage: typeof readUsage;
  codexList(signal: AbortSignal): Promise<CatalogEntry[]>;
  renew?(
    credential: OAuthCredential,
    signal: AbortSignal,
  ): Promise<OAuthCredential>;
  login(interaction: LoginInteraction): Promise<OAuthCredential>;
  submit?(id: string, value: string): void;
  openBrowser(url: string): Promise<void> | void;
  notify(): void;
}

type Attempt = {
  id: string;
  controller: AbortController;
  manual: boolean;
  tokenState?: string;
};

export class ModelService {
  private readonly running = new Map<
    string,
    { controller: AbortController; done: Promise<void> }
  >();
  private readonly usageCache = new Map<
    string,
    {
      controller: AbortController;
      expires: number;
      result: Promise<ModelUsage>;
    }
  >();
  private readonly refreshState = new Map<string, RefreshState>();
  private readonly reauth = new Set<string>();
  private loginState: LoginState = 'idle';
  private attempt?: Attempt;
  private closed = false;
  constructor(
    private readonly repo: ModelRepository,
    private readonly deps: Dependencies,
  ) {}

  private notify() {
    if (!this.closed) this.deps.notify();
  }

  private readCredential(kind: ProviderKind, stored: StoredCredential) {
    if (stored.type === 'none') {
      if (kind !== 'openai_compatible') throw new ModelFailure('invalid');
      return '';
    }
    if ((stored.type === 'oauth') !== (kind === 'openai_codex'))
      throw new ModelFailure('invalid');
    try {
      const value = this.deps.vault.open(stored.encrypted);
      if (value) return value;
    } catch {
      // 损坏或无法解密的凭据不能回退成无密钥连接。
    }
    throw new ModelFailure('storage');
  }

  snapshot(): ModelSnapshot {
    return {
      providers: this.repo.list().map((p) => {
        const stored = this.repo.credential(p.id);
        let credential: ModelSnapshot['providers'][number]['credential'] =
          'missing';
        if (stored?.type === 'none' && p.kind === 'openai_compatible') {
          credential = 'none';
        } else if (stored) {
          try {
            const value = this.readCredential(p.kind, stored);
            if (stored.type === 'oauth')
              oauthCredential.parse(JSON.parse(value));
            credential = this.reauth.has(p.id)
              ? 'reauth'
              : stored.expires && stored.expires <= Date.now()
                ? 'expired'
                : 'saved';
          } catch {
            credential = 'unavailable';
          }
        }
        return {
          id: p.id,
          kind: p.kind,
          name: p.name,
          baseUrl: p.baseUrl,
          enabled: !!p.enabled,
          credential,
          refresh: this.refreshState.get(p.id) ?? 'idle',
          models: this.repo.models(p.id),
        };
      }),
      login: { state: this.loginState, manual: this.attempt?.manual ?? false },
    };
  }

  private config(input: SaveProvider | DiscoverProvider) {
    const old = input.id
      ? this.repo.get(input.id)
      : input.kind === 'deepseek'
        ? this.repo.byKind('deepseek')
        : undefined;
    if ((input.id && !old) || (old && old.kind !== input.kind))
      throw new ModelFailure('invalid');
    const baseUrl =
      input.kind === 'deepseek'
        ? deepSeekUrl
        : normalizeEndpoint(input.baseUrl, input.allowRemoteHttp);
    if (input.apiKey) return { old, baseUrl, key: input.apiKey, replace: true };
    const stored = old && this.repo.credential(old.id);
    if (
      input.kind === 'openai_compatible' &&
      (input.apiKey === null || !old || stored?.type === 'none')
    ) {
      return {
        old,
        baseUrl,
        key: '',
        replace: stored?.type !== 'none' || old?.baseUrl !== baseUrl,
      };
    }
    if (!stored || old?.baseUrl !== baseUrl) throw new ModelFailure('invalid');
    return {
      old,
      baseUrl,
      key: this.readCredential(input.kind, stored),
      replace: false,
    };
  }

  save(params: SaveProvider) {
    const parsed = saveProvider.safeParse(params);
    if (!parsed.success) throw new ModelFailure('invalid');
    const input = parsed.data;
    const { old, baseUrl, key, replace } = this.config(input);
    const id = old?.id ?? crypto.randomUUID();
    const credential = !replace
      ? undefined
      : key
        ? {
            type: 'api_key' as const,
            encrypted: this.deps.vault.seal(key),
            expires: null,
          }
        : { type: 'none' as const, encrypted: null, expires: null };
    this.repo.save(
      {
        id,
        kind: input.kind,
        name: input.kind === 'deepseek' ? 'DeepSeek' : input.name,
        baseUrl,
      },
      credential,
      input.kind === 'openai_compatible' ? input.modelIds : undefined,
      input.kind === 'openai_compatible' ? input.enabledModelIds : undefined,
    );
    this.invalidate(id);
    this.notify();
    void this.refresh(id);
    return id;
  }

  private async preview(
    input: SaveProvider | DiscoverProvider,
  ): Promise<DiscoveryResult> {
    const { baseUrl, key } = this.config(input);
    try {
      const entries = await this.deps.discover(
        baseUrl,
        key,
        input.kind === 'openai_compatible',
        AbortSignal.timeout(8000),
      );
      // 与刷新目录时的 upsert 一致，同一 ID 取最后一条记录的名称和图片能力。
      const unique = new Map<string, CatalogEntry>();
      for (const entry of entries) unique.set(entry.id, entry);
      return { state: 'ready', models: [...unique.values()] };
    } catch (error) {
      if (
        error instanceof ModelFailure &&
        (error.code === 'auth' || error.code === 'manual')
      )
        return { state: error.code };
      return { state: 'unavailable' };
    }
  }

  discover(input: DiscoverProvider) {
    return this.preview(input);
  }

  async test(input: SaveProvider): Promise<RefreshState> {
    return (await this.preview(input)).state;
  }

  // 与发起对话使用相同的可用性规则，不为列出可委派的模型解密其他账号凭据。
  private enabledModels(id: string) {
    return this.repo
      .models(id)
      .filter((m) => m.enabled && (!m.missing || m.manual));
  }

  enabledModelIds(id: string) {
    return this.enabledModels(id).map((m) => m.id);
  }

  async forChat(id: string, modelId: string): Promise<ChatProvider> {
    const { provider } = await this.authorize(id, modelId);
    return provider;
  }

  async usage(id: string): Promise<ModelUsage> {
    if (this.closed) throw new ModelFailure('unavailable');
    const cached = this.usageCache.get(id);
    if (cached && cached.expires > Date.now()) return cached.result;
    const p = this.repo.get(id);
    if (!p?.enabled || p.kind === 'openai_compatible')
      throw new ModelFailure('invalid');
    const controller = new AbortController();
    const { signal } = controller;
    const load = async () => {
      try {
        const { provider, accountId } = await this.authorize(id);
        signal.throwIfAborted();
        if (provider.kind === 'openai_compatible')
          throw new ModelFailure('invalid');
        const result = await this.deps.usage(
          provider.kind,
          provider.key,
          accountId,
          signal,
        );
        signal.throwIfAborted();
        return result;
      } catch {
        throw new ModelFailure('unavailable');
      }
    };
    // 同一账号的模型共享额度，合并切换项目、窗口聚焦和可见性变化触发的请求。
    const result = load();
    this.usageCache.set(id, {
      controller,
      expires: Date.now() + 30_000,
      result,
    });
    return result;
  }

  private async authorize(
    id: string,
    modelId?: string,
  ): Promise<{ provider: ChatProvider; accountId?: string }> {
    const p = this.repo.get(id);
    const gatewayModels =
      p?.kind === 'openai_compatible' ? this.enabledModels(id) : undefined;
    const active = () =>
      modelId === undefined ||
      (gatewayModels ?? this.enabledModels(id)).some((m) => m.id === modelId);
    if (this.closed || !p?.enabled || !active())
      throw new ModelFailure('invalid');
    let stored = this.repo.credential(id);
    if (
      p.kind === 'openai_codex' &&
      stored?.expires &&
      stored.expires <= Date.now()
    ) {
      await this.refresh(id);
      if (
        this.closed ||
        this.repo.get(id)?.revision !== p.revision ||
        !active()
      )
        throw new ModelFailure('unavailable');
      stored = this.repo.credential(id);
    }
    if (!stored || this.reauth.has(id)) throw new ModelFailure('unavailable');
    const secret = this.readCredential(p.kind, stored);
    if (p.kind === 'openai_codex') {
      const oauth = oauthCredential.parse(JSON.parse(secret));
      if (oauth.expires <= Date.now()) throw new ModelFailure('unavailable');
      return {
        provider: { id, kind: p.kind, key: oauth.access, baseUrl: null },
        accountId: oauth.accountId,
      };
    }
    if (!p.baseUrl) throw new ModelFailure('invalid');
    return {
      provider: {
        id,
        kind: p.kind,
        key: secret,
        ...(gatewayModels && {
          visionModels: gatewayModels.filter(gatewayVision).map((m) => m.id),
        }),
        // 兼容网关在保存前已确认该地址，刷新和对话沿用已保存的协议。
        baseUrl:
          p.kind === 'deepseek'
            ? deepSeekUrl
            : normalizeEndpoint(p.baseUrl, true),
      },
    };
  }

  async refreshAfterProxyChange() {
    // 等待在途的目录读取和令牌续期，避免取消已轮换的刷新令牌。
    await Promise.all([...this.running.values()].map((task) => task.done));
    if (!this.closed) await this.startup(true);
  }
  async startup(force = false) {
    const ids = this.repo.list().map((p) => p.id);
    const batch = async () => {
      for (let id = ids.shift(); id && !this.closed; id = ids.shift())
        await this.refresh(id, force);
    };
    await Promise.all([batch(), batch(), batch()]);
  }

  private invalidate(id: string) {
    this.usageCache.get(id)?.controller.abort();
    this.usageCache.delete(id);
    this.running.get(id)?.controller.abort();
    this.running.delete(id);
    this.refreshState.delete(id);
    this.reauth.delete(id);
  }

  refresh(id: string, force = true): Promise<void> {
    if (this.closed) return Promise.resolve();
    const existing = this.running.get(id);
    if (existing) return existing.done;
    const p = this.repo.get(id);
    const stored = this.repo.credential(id);
    if (
      !p?.enabled ||
      !stored ||
      (!force && this.refreshState.get(id) === 'manual')
    )
      return Promise.resolve();
    const controller = new AbortController();
    const work = async () => {
      let result: RefreshState = 'unavailable';
      try {
        const value = this.readCredential(p.kind, stored);
        let models: CatalogEntry[];
        let oauth: OAuthCredential | undefined;
        if (p.kind === 'openai_codex') {
          try {
            oauth = oauthCredential.parse(JSON.parse(value));
          } catch {
            throw new ModelFailure('storage');
          }
          models = await this.deps.codexList(controller.signal);
        } else {
          if (!p.baseUrl) throw new ModelFailure('storage');
          models = await this.deps.discover(
            p.baseUrl,
            value,
            p.kind === 'openai_compatible',
            controller.signal,
          );
        }
        if (controller.signal.aborted || this.closed) return;
        try {
          if (
            !this.repo.publish(
              id,
              p.revision,
              p.kind === 'openai_codex' ? 'sdk' : 'remote',
              models,
            )
          )
            return;
        } catch {
          throw new ModelFailure('storage');
        }
        result = 'ready';
        if (
          oauth &&
          oauth.expires <= Date.now() &&
          this.deps.renew &&
          !this.reauth.has(id)
        ) {
          try {
            const next = await this.deps.renew(oauth, controller.signal);
            if (!controller.signal.aborted && !this.closed)
              this.repo.renew(
                id,
                p.revision,
                stored.version,
                this.deps.vault.seal(JSON.stringify(next)),
                next.expires,
              );
          } catch (error) {
            if (
              !controller.signal.aborted &&
              !this.closed &&
              error instanceof ModelFailure &&
              error.code === 'auth'
            )
              this.reauth.add(id);
          }
        }
      } catch (error) {
        if (
          error instanceof ModelFailure &&
          ['auth', 'manual', 'storage'].includes(error.code)
        )
          result = error.code as RefreshState;
      } finally {
        if (!this.closed && this.running.get(id)?.controller === controller) {
          this.running.delete(id);
          this.refreshState.set(id, result);
          this.notify();
        }
      }
    };
    // 先登记后执行；同步解密失败也能结束当前请求。
    const done = Promise.resolve().then(work);
    this.running.set(id, { controller, done });
    this.refreshState.set(id, 'refreshing');
    this.notify();
    return done;
  }

  setEnabled(id: string, enabled: boolean) {
    if (!this.repo.setEnabled(id, enabled)) throw new ModelFailure('invalid');
    this.invalidate(id);
    this.notify();
    if (enabled) void this.refresh(id);
  }
  setModelEnabled(id: string, mid: string, enabled: boolean) {
    this.enableModels(id, [mid], enabled);
  }
  enableModels(id: string, modelIds: string[], enabled: boolean) {
    const parsed = selectedModelIds.safeParse(modelIds);
    if (
      !parsed.success ||
      !this.repo.setModelsEnabled(id, parsed.data, enabled)
    )
      throw new ModelFailure('invalid');
    this.notify();
  }
  setManualModels(id: string, modelIds: string[]) {
    const parsed = manualModelIds.safeParse(modelIds);
    if (!parsed.success || !this.repo.setManualModels(id, parsed.data))
      throw new ModelFailure('invalid');
    this.notify();
  }
  setModelVision(id: string, mid: string, vision: boolean | null) {
    if (!this.repo.setModelVision(id, mid, vision))
      throw new ModelFailure('invalid');
    this.notify();
  }
  disconnect(id: string, remove = false) {
    const p = this.repo.get(id);
    if (!p) throw new ModelFailure('invalid');
    if (p.kind === 'openai_codex') {
      this.cancelLogin();
      this.loginState = 'idle';
    }
    if (remove) this.repo.remove(id);
    else this.repo.disconnect(id);
    this.invalidate(id);
    this.notify();
  }

  startLogin() {
    if (this.attempt || this.closed) throw new ModelFailure('busy');
    const attempt: Attempt = {
      id: crypto.randomUUID(),
      controller: new AbortController(),
      manual: false,
    };
    this.attempt = attempt;
    this.loginState = 'starting';
    this.notify();
    const timer = setTimeout(() => this.stop(attempt, 'timeout'), 5 * 60_000);
    const run = async () => {
      try {
        const credential = await this.deps.login({
          id: attempt.id,
          signal: attempt.controller.signal,
          browser: (raw) => {
            if (this.attempt !== attempt) return;
            try {
              const url = authUrl(raw);
              attempt.tokenState = url.searchParams.get('state') ?? undefined;
              if (!attempt.tokenState) throw new ModelFailure('invalid');
              this.loginState = 'browser';
              this.notify();
              void Promise.resolve(this.deps.openBrowser(url.href)).catch(() =>
                this.stop(attempt, 'failed'),
              );
            } catch {
              this.stop(attempt, 'failed');
            }
          },
          manual: () => {
            if (this.attempt !== attempt) return;
            attempt.manual = true;
            this.notify();
          },
        });
        if (this.attempt !== attempt || this.closed) return;
        this.loginState = 'saving';
        this.notify();
        const existing = this.repo.byKind('openai_codex');
        const id = existing?.id ?? crypto.randomUUID();
        try {
          const valid = oauthCredential.parse(credential);
          this.repo.save(
            { id, kind: 'openai_codex', name: 'OpenAI Codex', baseUrl: null },
            {
              type: 'oauth',
              encrypted: this.deps.vault.seal(JSON.stringify(valid)),
              expires: valid.expires,
            },
          );
        } catch {
          throw new ModelFailure('storage');
        }
        this.invalidate(id);
        this.attempt = undefined;
        this.loginState = 'connected';
        this.notify();
        void this.refresh(id);
      } catch (error) {
        this.stop(
          attempt,
          error instanceof ModelFailure && error.code === 'storage'
            ? 'storage'
            : 'failed',
        );
      } finally {
        clearTimeout(timer);
      }
    };
    void Promise.resolve().then(run);
  }
  submitCallback(value: string) {
    const attempt = this.attempt;
    if (!attempt?.manual || !attempt.tokenState || !this.deps.submit)
      throw new ModelFailure('invalid');
    this.deps.submit(attempt.id, validateCallback(value, attempt.tokenState));
    attempt.manual = false;
    this.notify();
  }
  private stop(attempt: Attempt, state: LoginState) {
    if (this.attempt !== attempt) return;
    this.attempt = undefined;
    this.loginState = state;
    attempt.controller.abort();
    this.notify();
  }
  cancelLogin() {
    if (this.attempt) this.stop(this.attempt, 'cancelled');
  }
  close() {
    this.closed = true;
    this.cancelLogin();
    for (const id of this.running.keys()) this.invalidate(id);
    for (const id of this.usageCache.keys()) this.invalidate(id);
  }
}
