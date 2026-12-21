import { FitAddon } from '@xterm/addon-fit';
import { Terminal as Xterm } from '@xterm/xterm';
import '@xterm/xterm/css/xterm.css';
import { useEffect, useRef, useState } from 'react';
import type { Scope } from './WorkspaceTools';

export default function Terminal({ scope }: { scope: Scope }) {
  const el = useRef<HTMLDivElement>(null);
  const [state, setState] = useState('连接中…');
  const [attempt, retry] = useState(0);
  const handle = useRef<string | undefined>(undefined);
  const [stopped, stop] = useState(false);
  useEffect(() => {
    const element = el.current;
    if (!element || stopped) return;
    setState(attempt ? '正在重新连接…' : '连接中…');
    let active = true;
    let id: string | undefined;
    const run = window.lure.environment;
    const term = new Xterm({
      disableStdin: true,
      fontSize: 13,
      scrollback: 5000,
      allowProposedApi: false,
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(element);
    fit.fit();
    const resize = new ResizeObserver(() => {
      if (element.clientWidth && element.clientHeight) fit.fit();
    });
    resize.observe(element);
    const failed = () => {
      if (active) {
        term.options.disableStdin = true;
        setState('终端连接中断，请重新连接。');
      }
    };
    const detach = (handle: string) =>
      run({ ...scope, action: 'detach', handle }).catch(() => {});
    async function connect() {
      try {
        const result = await run({
          ...scope,
          action: 'terminal',
          cols: term.cols,
          rows: term.rows,
        });
        if (!result.handle) throw Error();
        id = result.handle;
        if (!active) {
          await detach(id);
          return;
        }
        const key = id;
        handle.current = id;
        setState('关闭面板后终端继续运行');
        term.options.disableStdin = false;
        term.focus();
        term.onData((data) => {
          if (!active || term.options.disableStdin) return;
          for (let i = 0; i < data.length; ) {
            let end = Math.min(i + 32768, data.length);
            // 粘贴分块时保留完整的代理对，避免把非 BMP 字符拆成两个替换符。
            if (
              end < data.length &&
              data.charCodeAt(end - 1) >= 0xd800 &&
              data.charCodeAt(end - 1) <= 0xdbff
            )
              end--;
            void run({
              ...scope,
              action: 'input',
              handle: key,
              data: data.slice(i, end),
            }).catch(failed);
            i = end;
          }
        });
        term.onResize(
          ({ cols, rows }) =>
            void run({
              ...scope,
              action: 'resize',
              handle: key,
              cols,
              rows,
            }).catch(failed),
        );
        while (active) {
          const result = await run({ ...scope, action: 'read', handle: key });
          if (!active) return;
          if (result.data) {
            const bytes = Uint8Array.from(atob(result.data), (v) =>
              v.charCodeAt(0),
            );
            await new Promise<void>((resolve) => term.write(bytes, resolve));
          }
          if (result.ended) {
            term.options.disableStdin = true;
            setState('终端已退出或连接已中断');
            return;
          }
        }
      } catch {
        if (active) {
          term.options.disableStdin = true;
          setState(
            '无法连接终端，请检查连接。当前 pi-env 不支持 Windows 终端。',
          );
        }
      }
    }
    queueMicrotask(() => {
      if (active) void connect();
    });
    return () => {
      active = false;
      resize.disconnect();
      term.dispose();
      if (id && id === handle.current) {
        handle.current = undefined;
        void detach(id);
      }
    };
  }, [scope, attempt, stopped]);
  return (
    <>
      <div className="env-actions">
        <p role="status">{state}</p>
        <button
          type="button"
          onClick={() => {
            stop(false);
            retry((x) => x + 1);
          }}
        >
          {stopped ? '启动终端' : '重新连接'}
        </button>
        {!stopped && (
          <button
            type="button"
            disabled={!handle.current}
            onClick={async () => {
              const id = handle.current;
              if (!id) return;
              try {
                await window.lure.environment({
                  ...scope,
                  action: 'terminate',
                  handle: id,
                });
                handle.current = undefined;
                stop(true);
                setState('已结束');
              } catch {
                setState('未能确认终端已结束');
              }
            }}
          >
            结束终端
          </button>
        )}
      </div>
      {!stopped && <div className="env-terminal" ref={el} />}
    </>
  );
}
