import { type ComponentProps, isValidElement, memo } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { canHighlight } from '../tools/coding-words';
import { CodeLines } from '../tools/diff-lines';
import './markdown.css';

const plugins = [remarkGfm];
const components: Components = {
  pre({ children }) {
    const props = isValidElement<ComponentProps<'code'>>(children)
      ? children.props
      : undefined;
    const language = props?.className?.replace(/^language-/, '');
    const code = props?.children;
    return (
      <div className="chat-code-block">
        <div className="chat-code-heading">{language || 'text'}</div>
        <pre>
          {language &&
          !/^(?:text|txt|plaintext)$/i.test(language) &&
          typeof code === 'string' &&
          canHighlight(code) ? (
            <CodeLines
              key={language}
              path={language}
              className={props?.className}
              code={code}
            />
          ) : (
            children
          )}
        </pre>
      </div>
    );
  },
  // 消息只负责展示，不发起外部请求，也不在桌面窗口中导航。
  a: ({ children, href }) => <span title={href}>{children}</span>,
  img: ({ alt }) => (
    <span className="chat-image-label">图片：{alt || '未加载外部图片'}</span>
  ),
};

export const Markdown = memo(function Markdown({
  text,
  className,
}: {
  text: string;
  className?: string;
}) {
  return (
    <div className={className ? `chat-markdown ${className}` : 'chat-markdown'}>
      <ReactMarkdown remarkPlugins={plugins} skipHtml components={components}>
        {text}
      </ReactMarkdown>
    </div>
  );
});
