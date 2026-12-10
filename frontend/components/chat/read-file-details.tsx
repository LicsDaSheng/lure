import { useEffect, useState } from "react";
import { readImagePreview } from "../../lib/bridge";

export function ReadFileDetails({
  project,
  file,
}: {
  project: string;
  file: string;
}) {
  const [src, setSrc] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    readImagePreview(project, file)
      .then((url) => {
        if (active) setSrc(url);
      })
      .catch((reason) => {
        if (active) setError(String(reason));
      });
    return () => {
      active = false;
    };
  }, [project, file]);
  if (error)
    return (
      <p role="alert">
        无法预览图片：{file}（{error}）
      </p>
    );
  return src ? (
    <img
      src={src}
      alt={file}
      className="block max-w-full h-auto"
      onError={() => setError("图片解码失败")}
    />
  ) : (
    <span role="status">正在加载图片…</span>
  );
}
