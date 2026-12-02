import { isValidElement, lazy, Suspense, type ReactNode } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { openLink } from "../../lib/bridge";
import { CopyButton } from "./copy-button";
const HighlightedCode = lazy(() => import("./highlighted-code"));
function CodeBlock({ children }: { children: ReactNode }) {
  const code = isValidElement<{ children?: ReactNode; className?: string }>(
    children,
  )
    ? children.props
    : undefined;
  const value = typeof code?.children === "string" ? code.children : "";
  const language = code?.className?.replace(/^language-/, "") ?? "text";
  return (
    <div className="chat-code-block">
      <div className="chat-code-heading">
        <span>{language}</span>
        <CopyButton text={value} label="复制代码" />
      </div>
      <pre>
        <Suspense fallback={<code>{value}</code>}>
          <HighlightedCode text={value} language={language} />
        </Suspense>
      </pre>
    </div>
  );
}
export function Markdown({
  text,
  path,
  onError,
}: {
  text: string;
  path: string;
  onError: (message: string) => void;
}) {
  return (
    <div className="chat-markdown min-w-0 break-words text-sm leading-7">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        skipHtml
        components={{
          pre: ({ children }) => <CodeBlock>{children}</CodeBlock>,
          a: ({ href, children }) => (
            <a
              href={href}
              className="cursor-pointer text-primary underline underline-offset-4"
              onClick={(event) => {
                event.preventDefault();
                if (href)
                  void openLink(href, path).catch((error) =>
                    onError(String(error)),
                  );
              }}
            >
              {children}
            </a>
          ),
          img: ({ alt }) => (
            <span className="rounded border px-2 py-1 text-xs text-muted-foreground">
              图片：{alt || "未加载外部图片"}
            </span>
          ),
        }}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
}
