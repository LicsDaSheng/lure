import { useMemo, useRef } from "react";
import { messageImagePaths } from "../../lib/message-image-paths";
import { useNearViewport, useThumbnail } from "./image-budget";

function MessageImage({ project, file }: { project: string; file: string }) {
  const { src, onError } = useThumbnail(project, file, true);
  return src ? (
    <img
      className="chat-user-thumbnail"
      src={src}
      alt={file.split(/[\\/]/).at(-1) || file}
      title={file}
      onError={onError}
    />
  ) : null;
}

export function UserMessageBody({
  text,
  project,
}: {
  text: string;
  project: string;
}) {
  const files = useMemo(() => messageImagePaths(text), [text]);
  const bubble = useRef<HTMLDivElement>(null);
  const nearViewport = useNearViewport(bubble);
  const hasFiles = files.length > 0;
  return (
    <div ref={bubble} className="chat-user-bubble">
      <p className="whitespace-pre-wrap break-words">{text}</p>
      {nearViewport && hasFiles && (
        <div className="chat-user-thumbnails">
          {files.map((file) => (
            <MessageImage
              key={JSON.stringify([project, file])}
              project={project}
              file={file}
            />
          ))}
        </div>
      )}
    </div>
  );
}
