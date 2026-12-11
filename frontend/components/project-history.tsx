import { useEffect, useState } from "react";
import {
  Folder,
  Layers,
  MessageSquare,
  Plus,
  RefreshCw,
  Search,
  Trash2,
} from "lucide-react";
import type { Project } from "../lib/bridge";
import type { SessionList, SessionSummary } from "../lib/chat";
import { useDraftOperations } from "../lib/draft-operations";
import { listDrafts, type DraftSummary } from "../lib/local-drafts";
import { queryHistory } from "../lib/managed-chat-bridge";
import { HistoryLoading } from "./history-loading";
import { Button } from "./ui/button";

export function ProjectHistory({
  project,
  current,
  onSelect,
  onNew,
  onDraft,
  onDiscardDraft,
  currentDraft,
  draftRevision,
  historyRevision,
  disabled,
}: {
  project: Project;
  current?: string;
  onSelect: (session: SessionSummary) => void;
  disabled: boolean;
  onNew: () => void;
  onDraft: (id: string) => void;
  onDiscardDraft: (id: string) => Promise<void>;
  currentDraft?: string;
  draftRevision: number;
  historyRevision: number;
}) {
  const [drafts, setDrafts] = useState<DraftSummary[]>([]);
  const [draftError, setDraftError] = useState("");
  const [discardError, setDiscardError] = useState("");
  const operations = useDraftOperations();
  const draftRows: DraftSummary[] =
    currentDraft && !drafts.some((draft) => draft.id === currentDraft)
      ? [{ id: currentDraft, title: "", status: "editing" }, ...drafts]
      : drafts;
  const [search, setSearch] = useState("");
  const [cursors, setCursors] = useState<string[]>([]);
  const [page, setPage] = useState<SessionList>();
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError("");
    const delay = setTimeout(
      () => {
        void queryHistory(project.path, cursors.at(-1), search)
          .then((result) => {
            if (!cancelled) setPage(result);
          })
          .catch((reason) => {
            if (!cancelled) setError(String(reason));
          })
          .finally(() => {
            if (!cancelled) setLoading(false);
          });
      },
      search ? 200 : 0,
    );
    return () => {
      cancelled = true;
      clearTimeout(delay);
    };
  }, [project.path, search, cursors, revision, historyRevision]);
  useEffect(() => {
    let current = true;
    void listDrafts(project.path)
      .then((rows) => {
        if (current) {
          setDrafts(rows);
          setDraftError("");
        }
      })
      .catch((reason) => {
        if (current) setDraftError(String(reason));
      });
    return () => {
      current = false;
    };
  }, [project.path, revision, draftRevision]);
  return (
    <aside className="history-sidebar" aria-label="当前项目历史对话">
      <div className="history-tools">
        <label className="history-search">
          <Search size={17} />
          <input
            type="search"
            aria-label="搜索当前项目对话"
            placeholder="搜索对话"
            maxLength={160}
            value={search}
            onChange={(event) => {
              setSearch(event.target.value);
              setCursors([]);
            }}
          />
        </label>
        <Button
          variant="outline"
          size="icon"
          aria-label="刷新历史对话"
          title="刷新历史对话"
          onClick={() => setRevision((n) => n + 1)}
        >
          <RefreshCw />
        </Button>
      </div>
      <Button
        variant="secondary"
        className="mb-3"
        disabled={disabled}
        onClick={onNew}
      >
        <Plus />
        新建会话
      </Button>
      {draftError && (
        <p className="history-notice text-error" role="alert">
          无法读取草稿：{draftError}
        </p>
      )}
      {discardError && (
        <p className="history-notice text-error" role="alert">
          无法放弃草稿：{discardError}
        </p>
      )}
      {!!draftRows.length && (
        <ul aria-label="本地草稿" className="max-h-28 overflow-y-auto">
          {draftRows.map((draft) => (
            <li key={draft.id} className="relative">
              <button
                className="history-item history-draft-item"
                type="button"
                disabled={disabled || operations.has(draft.id)}
                aria-current={currentDraft === draft.id ? "true" : undefined}
                onClick={() => onDraft(draft.id)}
              >
                <MessageSquare size={16} />
                <div>
                  <strong>{draft.title || "新会话"}</strong>
                  <p>
                    {draft.status === "pending"
                      ? "送达待核对"
                      : draft.status === "saved"
                        ? "已确认保存"
                        : "本地草稿"}
                  </p>
                </div>
              </button>
              <Button
                variant="ghost"
                size="icon"
                className="absolute right-1.5 top-1/2 -translate-y-1/2"
                aria-label={`放弃草稿：${draft.title || "新会话"}`}
                title="放弃草稿"
                disabled={
                  disabled ||
                  operations.has(draft.id) ||
                  draft.status !== "editing"
                }
                onClick={() => {
                  setDiscardError("");
                  void onDiscardDraft(draft.id).catch((reason) =>
                    setDiscardError(String(reason)),
                  );
                }}
              >
                <Trash2 />
              </Button>
            </li>
          ))}
        </ul>
      )}
      <div className="history-heading">
        <span>
          <Layers size={18} />
          历史记录
        </span>
        <span className="history-count">{page?.sessions.length ?? "—"} 条</span>
      </div>
      <div className="history-scroll" aria-busy={loading}>
        {loading && !page && <HistoryLoading />}
        {error && (
          <p className="history-notice text-error" role="alert">
            无法读取历史对话：{error}
          </p>
        )}
        {!loading && !error && !page?.sessions.length && (
          <p className="history-notice">
            {search ? "没有匹配的对话" : "当前项目暂无历史对话"}
          </p>
        )}
        <ul aria-label="历史对话列表">
          {page?.sessions.map((item) => {
            const title = item.name || item.summary || "未命名对话";
            return (
              <li key={item.reference}>
                <button
                  type="button"
                  className="history-item"
                  disabled={disabled}
                  aria-label={`进入 ${title}`}
                  aria-current={current === item.reference ? "true" : undefined}
                  onClick={() => onSelect(item)}
                  title={title}
                >
                  <MessageSquare size={16} />
                  <div>
                    <div className="history-item-title">
                      <strong>{title}</strong>
                      <time dateTime={new Date(item.modified).toISOString()}>
                        {new Date(item.modified).toLocaleDateString("zh-CN", {
                          month: "2-digit",
                          day: "2-digit",
                        })}
                      </time>
                    </div>
                    {item.summary && <p>{item.summary}</p>}
                  </div>
                </button>
              </li>
            );
          })}
        </ul>
        {!!page?.skipped && (
          <p className="history-notice">
            已跳过 {page.skipped} 个无法读取的会话文件
          </p>
        )}
      </div>
      {(cursors.length > 0 || page?.nextCursor) && (
        <div className="flex justify-between">
          <Button
            variant="ghost"
            size="sm"
            disabled={!cursors.length || loading}
            onClick={() => setCursors((items) => items.slice(0, -1))}
          >
            上一页
          </Button>
          <Button
            variant="ghost"
            size="sm"
            disabled={!page?.nextCursor || loading}
            onClick={() =>
              setCursors((items) => [...items.slice(-31), page!.nextCursor!])
            }
          >
            下一页
          </Button>
        </div>
      )}
      <p className="history-help">
        草稿在首次发送时启动 Pi，确认保存后进入历史。
      </p>
      <div className="history-project" title={project.path}>
        <span className="history-folder">
          <Folder size={22} />
        </span>
        <div>
          <strong>{project.name}</strong>
          <p>{project.path}</p>
        </div>
      </div>
    </aside>
  );
}
