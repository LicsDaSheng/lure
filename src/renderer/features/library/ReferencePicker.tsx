import { ArrowLeft, ChevronRight, Sparkles, X } from 'lucide-react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  attachmentText,
  type LibraryPage,
  type LibraryRequest,
  type Material,
  pageSize,
  type Reference,
} from '../../../shared/library';
import type { ChatStore } from '../conversation/store';
import { CitationForm } from './Cite';

type Result = LibraryPage | null | undefined;

// 切换搜索词、预览或会话时，旧请求的结果不能短暂变成可点击的引用。
function usePage(request: LibraryRequest | undefined, delay = 0): Result {
  const [data, set] = useState<{ request: LibraryRequest; page: Result }>();
  useEffect(() => {
    if (!request) return;
    let current = true;
    const timer = setTimeout(async () => {
      try {
        const page = await window.lure.library.run(request);
        if (current) set({ request, page });
      } catch {
        if (current) set({ request, page: null });
      }
    }, delay);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [request, delay]);
  return data?.request === request ? data?.page : undefined;
}

export function useRecommendations(
  projectId: string,
  draft: string,
  refs: Reference[],
) {
  const query = refs.length < 4 ? draft.trim() : '';
  const request = useMemo<LibraryRequest | undefined>(
    () =>
      query && query.length <= 2000
        ? {
            projectId,
            kind: 'knowledge',
            input: { action: 'recommend', query },
          }
        : undefined,
    [projectId, query],
  );
  const result = usePage(request, 500);
  if (!result) return result;
  return result.items.flatMap((item, index) =>
    refs.some((ref) => ref.id === item.id)
      ? []
      : [{ item, reason: result.reasons?.[index] }],
  );
}

type Target = Pick<Material, 'kind' | 'id' | 'version'>;
type Mode = Material['kind'] | 'recommend';
export type PickerStart = Mode | Reference;
const modes = {
  note: '项目笔记',
  knowledge: '全局知识',
  recommend: '按消息推荐',
} as const;

type Props = {
  start: PickerStart;
  projectId: string;
  chat: ChatStore;
  draft: string;
  refs: Reference[];
  matches: ReturnType<typeof useRecommendations>;
  manage: (kind: Material['kind']) => void;
  close: () => void;
};

export function ReferencePicker({
  start,
  projectId,
  chat,
  draft,
  refs,
  matches,
  manage,
  close,
}: Props) {
  const snapshot = typeof start === 'string' ? undefined : start;
  const [mode, choose] = useState<Mode>(
    typeof start === 'string' ? start : start.kind,
  );
  const [query, search] = useState('');
  const [page, go] = useState(0);
  const [target, preview] = useState<Target>();
  const recommended = mode === 'recommend';
  const request = useMemo<LibraryRequest | undefined>(
    () =>
      snapshot || mode === 'recommend'
        ? undefined
        : {
            projectId,
            kind: mode,
            input: { action: 'search', compact: true, query, page },
          },
    [projectId, mode, query, page, snapshot],
  );
  const results = usePage(request, 120);
  const input = useRef<HTMLInputElement>(null);
  const back = useRef<HTMLButtonElement>(null);
  const dismiss = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (target) back.current?.focus();
    else if (snapshot || mode === 'recommend') dismiss.current?.focus();
    else input.current?.focus();
  }, [target, mode, snapshot]);
  const items = recommended
    ? matches
    : results?.items.map((item) => ({ item, reason: undefined }));
  const kind = mode === 'note' ? 'note' : 'knowledge';
  function message() {
    if (recommended) {
      if (refs.length >= 4) return '已引用 4 条资料。如需更换，请先移除一条。';
      if (!draft.trim())
        return '先在消息框描述任务，如「排查构建失败」。稍作停顿后会在本机匹配已发布的全局知识。';
      if (draft.trim().length > 2000)
        return '消息超过 2000 字，请切换到「全局知识」手动搜索。';
      if (matches === null)
        return '本机匹配失败，可切换到「全局知识」手动搜索，不影响发送。';
      if (!matches) return '正在本机匹配全局知识…';
      if (!matches.length)
        return '没有更多相关知识。可在「全局知识」中搜索其他关键词。';
      return '已在本机匹配当前消息。点击预览，核对适用条件后可添加引用。';
    }
    if (results === null) return '搜索失败，请重新打开或更换关键词。';
    if (!results) return '正在查找…';
    if (!results.items.length)
      return query
        ? '没有匹配的资料，试试其他关键词。'
        : `还没有${modes[kind]}。`;
    return '选择一条资料预览，再引用全文或选段。';
  }
  return (
    <>
      <div className="reference-heading">
        {target ? (
          <button
            type="button"
            className="library-link"
            ref={back}
            onClick={() => preview(undefined)}
          >
            <ArrowLeft size={15} aria-hidden="true" />
            {snapshot ? '返回引用' : '返回列表'}
          </button>
        ) : snapshot ? (
          <strong>本条消息将引用的内容</strong>
        ) : (
          <fieldset className="reference-modes" aria-label="资料来源">
            {(['note', 'knowledge', 'recommend'] as const).map((value) => (
              <button
                type="button"
                className="library-link"
                key={value}
                aria-pressed={mode === value}
                onClick={() => {
                  choose(value);
                  search('');
                  go(0);
                }}
              >
                {value === 'recommend' && (
                  <Sparkles size={14} aria-hidden="true" />
                )}
                {modes[value]}
              </button>
            ))}
          </fieldset>
        )}
        <button
          type="button"
          aria-label="关闭资料选择"
          className="library-link"
          ref={dismiss}
          onClick={close}
        >
          <X size={16} aria-hidden="true" />
        </button>
      </div>
      {target ? (
        <Preview
          projectId={projectId}
          chat={chat}
          target={target}
          close={close}
        />
      ) : snapshot ? (
        <div className="reference-preview">
          <pre>{attachmentText([snapshot])}</pre>
          <button
            type="button"
            className="model-button"
            onClick={() => preview(snapshot)}
          >
            核对最新版
          </button>
        </div>
      ) : (
        <>
          {!recommended && (
            <input
              ref={input}
              type="search"
              aria-label="搜索资料"
              placeholder={`搜索${modes[kind]}`}
              value={query}
              maxLength={256}
              onChange={(event) => {
                search(event.target.value);
                go(0);
              }}
              onKeyDown={(event) => {
                // 搜索框在消息表单内，回车不能提交草稿。
                if (event.key === 'Enter' && !event.nativeEvent.isComposing)
                  event.preventDefault();
              }}
            />
          )}
          <p role="status">{message()}</p>
          <div className="reference-results" key={`${mode}:${page}`}>
            {items?.map(({ item, reason }) => (
              <button type="button" key={item.id} onClick={() => preview(item)}>
                <span>
                  <strong>
                    {item.title}
                    {refs.some((ref) => ref.id === item.id) && ' · 已引用'}
                  </strong>
                  <small>{item.abstract || item.body}</small>
                  {reason && <small>匹配：{reason}</small>}
                  {item.applicability && (
                    <small>适用：{item.applicability}</small>
                  )}
                </span>
                <ChevronRight size={16} aria-hidden="true" />
              </button>
            ))}
          </div>
          {results && results.total > pageSize && (
            <div className="model-actions">
              <button
                className="library-link"
                type="button"
                disabled={!page}
                onClick={() => go(page - 1)}
              >
                上一页
              </button>
              {page + 1} / {Math.ceil(results.total / pageSize)}
              <button
                className="library-link"
                type="button"
                disabled={(page + 1) * pageSize >= results.total}
                onClick={() => go(page + 1)}
              >
                下一页
              </button>
            </div>
          )}
          {!recommended && results && !results.total && !query && (
            <button
              type="button"
              className="library-link"
              onClick={() => {
                close();
                manage(kind);
              }}
            >
              前往{modes[kind]}
            </button>
          )}
        </>
      )}
    </>
  );
}

function Preview({
  projectId,
  target,
  chat,
  close,
}: Pick<Props, 'projectId' | 'chat' | 'close'> & { target: Target }) {
  // 搜索只返回摘要，引用必须重新读取完整正文，不能把摘要当作全文。
  const request = useMemo<LibraryRequest>(
    () => ({
      projectId,
      kind: target.kind,
      input: { action: 'read', id: target.id },
    }),
    [projectId, target],
  );
  const result = usePage(request);
  if (result === undefined) return <p role="status">正在读取正文…</p>;
  const item = result?.items[0];
  if (
    !item ||
    item.removed ||
    item.id !== target.id ||
    item.kind !== target.kind
  )
    return <p role="alert">资料不可用，请返回列表重新选择。</p>;
  return (
    <div className="reference-preview">
      <strong>
        {item.title} · {modes[item.kind]} v{item.version}
      </strong>
      {item.version !== target.version && (
        <p role="status">版本已变更，请核对最新正文。</p>
      )}
      {item.applicability && <p>适用条件：{item.applicability}</p>}
      <CitationForm
        item={item}
        chat={chat}
        projectId={projectId}
        close={close}
      />
    </div>
  );
}
