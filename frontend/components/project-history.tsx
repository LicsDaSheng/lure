import { useEffect, useState } from "react";
import { FilePenLine, MessageSquare, RefreshCw, Trash2 } from "lucide-react";
import type { Project } from "../lib/bridge";
import type { SessionList, SessionSummary } from "../lib/chat";
import { useDraftOperations } from "../lib/draft-operations";
import { listDrafts, type DraftSummary } from "../lib/local-drafts";
import { queryHistory } from "../lib/managed-chat-bridge";
import { sessionTitle } from "../lib/workspace";
import { HistoryLoading } from "./history-loading";
import { Button } from "./ui/button";

export function ProjectHistory({
  project,
  current,
  onSelect,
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
  onDraft: (id: string) => void;
  onDiscardDraft: (id: string) => Promise<void>;
  currentDraft?: string;
  draftRevision: number;
  historyRevision: number;
}) {
  const [drafts, setDrafts] = useState<DraftSummary[]>([]);
  const [draftError, setDraftError] = useState("");
  const [discardError, setDiscardError] = useState("");
  const [retryDrafts, setRetryDrafts] = useState(0);
  const operations = useDraftOperations();
  const draftRows: DraftSummary[] =
    currentDraft && !drafts.some((draft) => draft.id === currentDraft)
      ? [{ id: currentDraft, title: "", status: "editing" }, ...drafts]
      : drafts;

  const [cursors, setCursors] = useState<string[]>([]);
  const [result, setResult] = useState<{
    key: string;
    page?: SessionList;
    error?: string;
    loading: boolean;
  }>();
  const [revision, setRevision] = useState(0);
  const cursor = cursors.at(-1);
  const key = JSON.stringify([project.path, cursor]);
  const matching = result?.key === key ? result : undefined;
  const page = matching?.page;
  const loading = matching?.loading ?? true;
  const error = matching?.error;
  const reloadHistory = () => setRevision((n) => n + 1);

  useEffect(() => {
    let cancelled = false;
    setResult((current) => ({
      key,
      page: current?.key === key ? current.page : undefined,
      loading: true,
    }));
    void queryHistory(project.path, cursor)
      .then((page) => {
        if (!cancelled) setResult({ key, page, loading: false });
      })
      .catch((reason) => {
        if (!cancelled)
          setResult((current) => ({
            key,
            page: current?.key === key ? current.page : undefined,
            error: String(reason),
            loading: false,
          }));
      });
    return () => {
      cancelled = true;
    };
  }, [project.path, cursor, key, revision, historyRevision]);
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
  }, [project.path, retryDrafts, draftRevision]);

  return (
    <section
      className="project-history"
      aria-label={`${project.name} 的历史对话`}
    >
      {draftError && (
        <div className="workspace-issue" role="alert">
          <p>无法读取草稿：{draftError}</p>
          <Button
            variant="outline"
            size="sm"
            onClick={() => setRetryDrafts((n) => n + 1)}
          >
            重试读取草稿
          </Button>
        </div>
      )}
      {discardError && (
        <p className="workspace-issue" role="alert">
          无法放弃草稿：{discardError}
        </p>
      )}
      {!!draftRows.length && (
        <>
          <p className="project-history-label" aria-hidden="true">
            草稿
          </p>
          <ul role="list" aria-label="本地草稿">
            {draftRows.map((draft) => (
              <li key={draft.id} className="project-draft-line">
                <button
                  className="session-entry"
                  type="button"
                  disabled={disabled || operations.has(draft.id)}
                  aria-current={currentDraft === draft.id ? "true" : undefined}
                  onClick={() => onDraft(draft.id)}
                >
                  <FilePenLine size={15} aria-hidden="true" />
                  <span className="session-entry-text">
                    <strong>{draft.title || "新会话"}</strong>
                    <span className="session-entry-detail">
                      {draft.status === "pending"
                        ? "送达待核对"
                        : draft.status === "saved"
                          ? "已确认保存"
                          : "本地草稿"}
                    </span>
                  </span>
                </button>
                <Button
                  variant="ghost"
                  size="icon"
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
                  <Trash2 aria-hidden="true" />
                </Button>
              </li>
            ))}
          </ul>
        </>
      )}
      <div className="project-history-heading">
        <p className="project-history-label" aria-hidden="true">
          历史对话
        </p>
        <div className="project-history-actions">
          {(cursors.length > 0 || page?.nextCursor) && (
            <div
              className="project-history-pagination"
              role="group"
              aria-label="历史分页"
            >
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
                onClick={() => {
                  const next = page?.nextCursor;
                  if (next) setCursors((items) => [...items.slice(-31), next]);
                }}
              >
                下一页
              </Button>
            </div>
          )}
          <Button
            variant="ghost"
            size="icon"
            aria-label="刷新历史对话"
            title="刷新历史对话"
            disabled={loading}
            onClick={reloadHistory}
          >
            <RefreshCw aria-hidden="true" />
          </Button>
        </div>
      </div>
      <div aria-busy={loading}>
        {loading && !page && <HistoryLoading />}
        {error && (
          <div className="workspace-issue" role="alert">
            <p>无法读取历史对话：{error}</p>
            <Button variant="outline" size="sm" onClick={reloadHistory}>
              重试读取历史
            </Button>
          </div>
        )}
        {!loading && !error && !page?.sessions.length && (
          <p className="session-sidebar-empty">当前项目暂无历史对话</p>
        )}
        {!!page?.sessions.length && (
          <ul role="list" aria-label="历史对话列表">
            {page.sessions.map((item) => {
              const title = sessionTitle(item.name, item.summary);
              const modified = new Date(item.modified);
              return (
                <li key={item.reference}>
                  <button
                    type="button"
                    className="session-entry"
                    disabled={disabled}
                    aria-label={`进入 ${title}`}
                    aria-current={
                      current === item.reference ? "true" : undefined
                    }
                    onClick={() => onSelect(item)}
                    title={title}
                  >
                    <MessageSquare size={15} aria-hidden="true" />
                    <span className="session-entry-text">
                      <span className="session-entry-heading">
                        <strong>{title}</strong>
                        <time dateTime={modified.toISOString()}>
                          {modified.toLocaleDateString("zh-CN", {
                            month: "2-digit",
                            day: "2-digit",
                          })}
                        </time>
                      </span>
                      {item.summary && item.summary !== title && (
                        <span className="session-entry-detail">
                          {item.summary}
                        </span>
                      )}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        {!!page?.skipped && (
          <p className="session-sidebar-empty">
            已跳过 {page.skipped} 个无法读取的会话文件
          </p>
        )}
      </div>
    </section>
  );
}
