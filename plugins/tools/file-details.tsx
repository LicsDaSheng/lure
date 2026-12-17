import { useState } from 'react';
import { CodeBlock, LoadButton } from './code-block';
import type { CardProps } from './coding-cards';
import { changeLabel } from './coding-words';
import { useToolContent } from './use-tool-content';

export function EditDetail({ message, load }: CardProps) {
  const { changes, editError, status, path } = message;
  const data = useToolContent(changes?.more, load, changes?.code);
  return (
    <>
      {changes && (
        <CodeBlock
          data={data}
          label={changeLabel(status, changes)}
          path={path}
          source={changes.source}
        />
      )}
      {editError && <div className="work-command-error">{editError}</div>}
    </>
  );
}

export function FileDetail({ message, load }: CardProps) {
  const { detailRef, preview, fileError, path } = message;
  const data = useToolContent(detailRef, load, preview);
  const [broken, setBroken] = useState(false);
  const [zoom, setZoom] = useState(false);
  const writing = message.name === 'write';
  const label = writing
    ? message.status === 'success'
      ? '写入内容'
      : '拟写入内容'
    : '文件预览';
  return (
    <>
      {detailRef?.kind === 'image' ? (
        data.waiting ? (
          <div className="tool-code-actions">
            <LoadButton data={data} />
          </div>
        ) : !data.image || broken ? (
          <p className="work-command-error">无法显示图片</p>
        ) : (
          <button
            className="work-image"
            type="button"
            aria-pressed={zoom}
            title={zoom ? '适应宽度' : '查看原图'}
            onClick={() => setZoom(!zoom)}
          >
            <img
              alt={path}
              onError={() => setBroken(true)}
              src={`data:${data.image.mimeType};base64,${data.image.data}`}
            />
          </button>
        )
      ) : (
        (preview !== undefined || detailRef) && (
          <CodeBlock
            path={path}
            data={data}
            label={label}
            limited={message.outputLimited || (!detailRef && message.truncated)}
          />
        )
      )}
      {fileError && <div className="work-command-error">{fileError}</div>}
    </>
  );
}
