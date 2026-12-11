import { useRef } from "react";
import { useNearViewport, useThumbnail } from "./image-budget";

export function ReadFileDetails({
  project,
  file,
}: {
  project: string;
  file: string;
}) {
  const box = useRef<HTMLDivElement>(null);
  const visible = useNearViewport(box);
  const { src, error, onError } = useThumbnail(project, file, visible);
  if (error)
    return (
      <p role="alert">
        无法预览图片：{file}（{error}）
      </p>
    );
  return (
    <div ref={box} className="min-h-6">
      {src ? (
        <img
          src={src}
          alt={file}
          onError={onError}
          className="block max-w-full h-auto"
        />
      ) : (
        <span role="status">图片预览</span>
      )}
    </div>
  );
}
