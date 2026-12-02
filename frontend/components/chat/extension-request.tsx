import { useState } from "react";
import type { UiRequest } from "../../lib/chat";
import { Button } from "../ui/button";
export function ExtensionRequest({
  request,
  onRespond,
}: {
  request: UiRequest;
  onRespond: (response: {
    confirmed?: boolean;
    value?: string;
    cancelled?: boolean;
  }) => Promise<void>;
}) {
  const [value, setValue] = useState(request.value);
  const [sending, setSending] = useState(false);
  const send = async (response: {
    confirmed?: boolean;
    value?: string;
    cancelled?: boolean;
  }) => {
    if (sending) return;
    setSending(true);
    try {
      await onRespond(response);
    } finally {
      setSending(false);
    }
  };
  return (
    <div
      role="group"
      aria-label={request.title}
      className="mx-auto my-3 w-full max-w-[760px] rounded-xl border border-warning/30 bg-popover p-4"
    >
      <h3 className="text-sm font-medium text-warning">{request.title}</h3>
      {request.message && (
        <p className="mt-2 whitespace-pre-wrap text-xs text-muted-foreground">
          {request.message}
        </p>
      )}
      {request.expiresAt && (
        <p className="mt-2 text-[11px] text-muted-foreground">
          此请求有时限，过期后自动取消。
        </p>
      )}
      {request.method === "confirm" ? (
        <div className="mt-4 flex gap-2">
          <Button
            disabled={sending}
            variant="outline"
            onClick={() => void send({ confirmed: false })}
          >
            拒绝
          </Button>
          <Button
            disabled={sending}
            onClick={() => void send({ confirmed: true })}
          >
            允许
          </Button>
        </div>
      ) : request.method === "select" ? (
        <div className="mt-3 flex flex-wrap gap-2">
          {request.options.map((option, index) => (
            <Button
              disabled={sending}
              key={index}
              variant="outline"
              onClick={() => void send({ value: option })}
            >
              {option}
            </Button>
          ))}
        </div>
      ) : (
        <form
          className="mt-3"
          onSubmit={(event) => {
            event.preventDefault();
            void send({ value });
          }}
        >
          {request.method === "editor" ? (
            <textarea
              aria-label="扩展输入"
              className="min-h-24 w-full rounded-lg border bg-input p-3 text-sm outline-none focus:ring-2 focus:ring-ring"
              value={value}
              onChange={(event) => setValue(event.target.value)}
            />
          ) : (
            <input
              aria-label="扩展输入"
              className="h-9 w-full rounded-lg border bg-input px-3 text-sm outline-none focus:ring-2 focus:ring-ring"
              placeholder={request.placeholder}
              value={value}
              onChange={(event) => setValue(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && event.nativeEvent.isComposing)
                  event.preventDefault();
              }}
            />
          )}
          <Button className="mt-3" type="submit" disabled={sending}>
            提交
          </Button>
        </form>
      )}
      <Button
        className="mt-2"
        variant="ghost"
        size="sm"
        disabled={sending}
        onClick={() => void send({ cancelled: true })}
      >
        取消请求
      </Button>
    </div>
  );
}
