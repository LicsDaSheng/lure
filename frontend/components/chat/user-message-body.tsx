import { useEffect, useMemo, useRef, useState } from "react";
import { readImagePreview } from "../../lib/bridge";
import { messageImagePaths } from "../../lib/message-image-paths";

function MessageImage({ project, file }: { project: string; file: string }) {
  const [src, setSrc] = useState("");
  useEffect(() => {
    let active = true;
    void readImagePreview(project, file)
      .then((url) => {
        if (active) setSrc(url);
      })
      .catch(() => {
        // 缺失、非图片或超限时仍保留消息原文。
      });
    return () => {
      active = false;
    };
  }, [project, file]);
  return src ? (
    <img
      className="chat-user-thumbnail"
      src={src}
      alt={file.split(/[\\/]/).at(-1) || file}
      title={file}
      onError={() => setSrc("")}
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
  const [nearViewport, setNearViewport] = useState(
    () => typeof IntersectionObserver === "undefined",
  );
  const hasFiles = files.length > 0;
  useEffect(() => {
    if (nearViewport || !hasFiles || !bubble.current) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting))
          setNearViewport(true);
      },
      { rootMargin: "160px" },
    );
    observer.observe(bubble.current);
    return () => observer.disconnect();
  }, [hasFiles, nearViewport]);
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
