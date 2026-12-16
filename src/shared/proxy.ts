import { z } from 'zod';

const endpoint = z
  .string()
  .trim()
  .max(2048)
  .refine((raw) => {
    if (!raw) return true;
    if (!/^https?:\/\/[^\s/?#@\\]+\/?$/i.test(raw)) return false;
    try {
      const url = new URL(raw);
      return (
        !!url.hostname && url.port !== '0' && !url.username && !url.password
      );
    } catch {
      return false;
    }
  });
const bypass = z
  .string()
  .trim()
  .max(4096)
  .refine((value) => {
    if (!value || value === '*') return true;
    return value.split(/[,\s]+/).every((rule) => {
      if (rule === '::1') return true;
      const host = rule.replace(/^\*?\./, '');
      if (!host || /[/?#@*\\]/.test(host)) return false;
      try {
        return !!new URL(`http://${host}`).hostname;
      } catch {
        return false;
      }
    });
  });
export const proxySettings = z
  .strictObject({
    enabled: z.boolean(),
    httpProxy: endpoint,
    httpsProxy: endpoint,
    noProxy: bypass,
  })
  .refine((value) => !value.enabled || !!(value.httpProxy || value.httpsProxy));
export type ProxySettings = z.infer<typeof proxySettings>;
export const proxyTestResult = z.strictObject({ connected: z.boolean() });

// 单填任一代理时覆盖两种协议，避免另一种协议意外直连。
export function proxyEnvironment(
  settings: ProxySettings,
): Record<string, string> {
  if (!settings.enabled) return {};
  const bypass = settings.noProxy
    .split(/[,\s]+/)
    .map((rule) => (rule === '::1' ? '[::1]' : rule))
    .join(',');
  return {
    http_proxy: settings.httpProxy || settings.httpsProxy,
    https_proxy: settings.httpsProxy || settings.httpProxy,
    // 显式空列表避免客户端回退到宿主环境的 NO_PROXY。
    no_proxy: bypass || ' ',
  };
}

// 两个进程分别注入原生安装函数；每次先恢复基线，避免叠加多层代理。
export function proxyRuntime(
  install: (env: Record<string, string>) => () => void,
) {
  let previous: ProxySettings | undefined;
  let restore: (() => void) | undefined;
  return (config: ProxySettings) => {
    restore?.();
    restore = undefined;
    try {
      if (config.enabled) restore = install(proxyEnvironment(config));
      previous = config;
    } catch (error) {
      if (previous?.enabled) restore = install(proxyEnvironment(previous));
      throw error;
    }
  };
}
