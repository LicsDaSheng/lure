import { request as requestHttp, setGlobalProxyFromEnv } from 'node:http';
import { request as requestHttps } from 'node:https';
import {
  type ProxySettings,
  proxyEnvironment,
  proxyRuntime,
} from '../../shared/proxy';
import type { Settings } from '../repositories';
import type { Host } from '../runtime/host';

export class ProxyFailure extends Error {
  constructor(readonly code: 'busy' | 'unavailable' | 'storage' | 'invalid') {
    super(code);
  }
}

// 仅验证草稿代理是否允许建立指定的 HTTPS 隧道，不改变任一进程的活动配置。
function probe(proxy: string): Promise<boolean> {
  const url = new URL(proxy);
  const request = url.protocol === 'https:' ? requestHttps : requestHttp;
  const target = 'auth.openai.com:443';
  return new Promise((resolve) => {
    const req = request(url, {
      method: 'CONNECT',
      path: target,
      headers: { Host: target },
      agent: false,
      signal: AbortSignal.timeout(8000),
    });
    req.once('connect', (response, socket) => {
      socket.destroy();
      resolve(response.statusCode === 200);
    });
    req.once('error', () => resolve(false));
    req.once('close', () => resolve(false));
    req.end();
  });
}

export class ProxyService {
  private readonly apply = proxyRuntime(setGlobalProxyFromEnv);
  private updating = false;
  private closed = false;
  constructor(
    private settings: Settings,
    private host: Host,
    private refresh: () => Promise<void>,
  ) {
    this.apply(settings.proxy());
  }
  async test(config: ProxySettings) {
    if (!config.enabled) throw new ProxyFailure('invalid');
    const { https_proxy } = proxyEnvironment(config);
    if (!https_proxy) throw new ProxyFailure('invalid');
    return { connected: await probe(https_proxy) };
  }
  async update(next: ProxySettings) {
    if (this.closed) throw new ProxyFailure('unavailable');
    if (this.updating) throw new ProxyFailure('busy');
    const old = this.settings.proxy();
    this.updating = true;
    try {
      try {
        await this.host.applyProxy(next);
      } catch {
        throw new ProxyFailure('unavailable');
      }
      if (this.closed) throw new ProxyFailure('unavailable');
      // 回执到达后，同步切换主进程并写库；不持有事务等待 IPC。
      try {
        this.apply(next);
        this.settings.setProxy(next);
      } catch {
        this.apply(old);
        try {
          await this.host.applyProxy(old);
        } catch {
          this.host.resetProxyWorker();
        }
        throw new ProxyFailure('storage');
      }
      void this.refresh().catch(() =>
        console.warn('代理变更后刷新模型目录失败'),
      );
      return next;
    } finally {
      this.updating = false;
    }
  }
  close() {
    this.closed = true;
  }
}
