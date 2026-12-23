import { CircleCheck, RefreshCw } from 'lucide-react';
import { useEffect, useState, useSyncExternalStore } from 'react';
import type {
  ChatSnapshot,
  ModelError,
  ModelRetry,
} from '../../../shared/chat';
import type { ConversationModel } from './conversation-model';
import './model-retry.css';

const reasons: Record<ModelError, string> = {
  network: '网络连接异常',
  timeout: '模型请求超时',
  rate_limit: '模型服务限流',
  service: '模型服务暂时不可用',
  auth: '模型授权失败，请检查授权或 API Key',
  quota: '模型额度不足，请检查余额或切换模型',
};

export function modelFailureMessage({ modelError, retries }: ChatSnapshot) {
  const message = modelError ? reasons[modelError] : '模型服务请求失败';
  return retries ? `${message}，已自动重试 ${retries} 次。` : `${message}。`;
}

// 只显示调度器的截止时间；即使本地时钟已到期也不推断请求已经发出。
function WaitTime({ at }: { at: number }) {
  const [seconds, setSeconds] = useState(() =>
    Math.ceil((at - Date.now()) / 1000),
  );
  useEffect(() => {
    let timer: number | undefined;
    const tick = () => {
      const ms = at - Date.now();
      setSeconds(Math.ceil(ms / 1000));
      if (ms > 0) timer = window.setTimeout(tick, ms % 1000 || 1000);
    };
    tick();
    return () => window.clearTimeout(timer);
  }, [at]);
  return (
    <span aria-live="off">{seconds > 0 ? `${seconds} 秒后` : '即将'}</span>
  );
}

export function RetryLine({ retry }: { retry: ModelRetry }) {
  const { phase, reason, retryAt, attempt, maxRetries } = retry;
  return (
    <p className="chat-model-retry" role="status">
      <RefreshCw size={14} aria-hidden="true" />
      <span>
        {phase === 'waiting' ? (
          <>
            {reason ? reasons[reason] : '模型请求暂时失败'}，
            {retryAt === undefined ? (
              '等待'
            ) : (
              <WaitTime key={retryAt} at={retryAt} />
            )}
            自动重试
          </>
        ) : (
          '正在重试模型请求'
        )}
        {attempt > maxRetries
          ? `（第 ${attempt} 次）`
          : `（${attempt}/${maxRetries}）`}
      </span>
    </p>
  );
}

export function RetryNotice({
  model,
  completed,
}: {
  model: ConversationModel;
  completed: boolean;
}) {
  const layout = useSyncExternalStore(
    model.layout.subscribe,
    model.layout.read,
  );
  const run = model.run;
  const retrying = layout.retry && run?.id;
  const [recent, setRecent] = useState<string>();
  const stale = run
    ? run.stopping || run.mainIdle || run.id !== recent
    : !completed;
  useEffect(() => {
    if (retrying) {
      setRecent(retrying);
    } else if (stale) {
      setRecent(undefined);
    } else if (recent) {
      const timer = window.setTimeout(() => setRecent(undefined), 2000);
      return () => window.clearTimeout(timer);
    }
  }, [retrying, recent, stale]);

  if (layout.retry) return <RetryLine retry={layout.retry} />;
  // 失败和取消也会清空 retry，只有收到新内容或已确认完成才能提示恢复。
  if (!recent || stale) return null;
  if (run && !layout.answering && !layout.thinking && !layout.executing)
    return null;
  return (
    <p className="chat-model-retry" data-recovered role="status">
      <CircleCheck size={14} aria-hidden="true" />
      模型请求已恢复
    </p>
  );
}
