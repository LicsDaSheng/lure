import { CodeBlock } from './code-block';
import type { CardProps } from './coding-cards';
import { useToolContent } from './use-tool-content';

export function CommandDetail({ message, load }: CardProps) {
  const prompt = useToolContent(message.commandRef, load, message.path);
  const output = useToolContent(message.detailRef, load, message.preview ?? '');
  return (
    <div className="work-terminal">
      <CodeBlock
        label="Terminal"
        prompt={prompt}
        data={output}
        error={message.commandError}
        limited={
          message.outputLimited || (!message.detailRef && message.truncated)
        }
      />
      {message.fullOutputPath && (
        <p className="work-note">
          完整输出临时文件：<code>{message.fullOutputPath}</code>
        </p>
      )}
    </div>
  );
}
