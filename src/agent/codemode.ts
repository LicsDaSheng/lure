import {
  CodemodeSandbox,
  parseCodemodeSource,
} from '@earendil-works/pi-codemode';
import { type Extension, hook, ToolTask } from '@earendil-works/pi-durable';
import {
  CODEMODE_TOOL_NAME,
  createCodemodeExtension,
} from '@earendil-works/pi-durable/codemode';

// 所有会话共享进程预算。SDK 仅在实际退出（或构造失败）后归还名额。
let workers = 0;
function acquireWorker() {
  if (workers >= 2) throw Error('CodeMode 正忙，请稍后再试或改用直接工具');
  workers++;
  return () => {
    workers--;
  };
}

// 写入 Durable 的 intent，而不是每次恢复时重置计时器。
export function scriptOptions(source: string) {
  const { code, options } = parseCodemodeSource(source);
  const timeout_ms = options.timeoutMs ?? 60_000;
  const max_output_tokens = options.maxOutputTokens ?? 2_000;
  if (timeout_ms > 300_000 || max_output_tokens > 8_000)
    throw Error('timeout_ms 最大 300000，max_output_tokens 最大 8000');
  const header = `// @options: ${JSON.stringify({ timeout_ms, max_output_tokens })}`;
  return {
    timeout_ms,
    max_output_tokens,
    code: header + (source === code ? `\n${source}` : code),
  };
}

export function codemode(allowed: ReadonlySet<string>) {
  const sandbox = new CodemodeSandbox({
    memoryLimitBytes: 64 * 1024 * 1024,
    acquireWorker,
  });
  const extension = createCodemodeExtension({
    sandbox,
    models: false,
    inlineBudget: 0,
  });
  const policy: Extension = {
    name: 'lure.codemode-policy',
    hooks: [
      hook(ToolTask, {
        beforeTool(call) {
          if (call.parent) {
            if (!allowed.has(call.name))
              return { block: '不允许嵌套调用此工具' };
            return;
          }
          if (call.name !== CODEMODE_TOOL_NAME) return;
          const code = call.arguments.code;
          if (typeof code !== 'string')
            return { block: '需要 JavaScript 脚本' };
          try {
            return { arguments: { code: scriptOptions(code).code } };
          } catch (error) {
            return {
              block: error instanceof Error ? error.message : '脚本选项无效',
            };
          }
        },
      }),
    ],
  };
  return { extension, policy, close: () => sandbox.close() };
}
