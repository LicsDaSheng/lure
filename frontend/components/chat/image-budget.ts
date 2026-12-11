import {
  createContext,
  useContext,
  useEffect,
  useState,
  type RefObject,
} from "react";
import { readImagePreview } from "../../lib/bridge";
import { invoke } from "@tauri-apps/api/core";

export const PreviewEnabled = createContext(true);
let slots = 0;
const available = new Set<() => void>();

export function useNearViewport(
  element: RefObject<HTMLElement | null>,
  margin = "160px",
) {
  const [visible, setVisible] = useState(
    () => typeof IntersectionObserver === "undefined",
  );
  useEffect(() => {
    if (!element.current || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => setVisible(entries.some((entry) => entry.isIntersecting)),
      { rootMargin: margin },
    );
    observer.observe(element.current);
    return () => observer.disconnect();
  }, [element, margin]);
  return visible;
}

export function useThumbnail(
  project: string,
  file: string,
  near: boolean,
  attachment = false,
  draftId?: string,
) {
  const enabled = useContext(PreviewEnabled);
  const [src, setSrc] = useState("");
  const [error, setError] = useState("");
  const [invalid, setInvalid] = useState(false);
  useEffect(() => {
    if (!near || !enabled || !file || invalid) return;
    let active = true;
    let release: (() => void) | undefined;
    let objectUrl: string | undefined;
    let loaded = false;
    const request = () => {
      if (!active || slots >= 4) return;
      available.delete(request);
      slots++;
      release = () => {
        if (!release) return;
        release = undefined;
        slots--;
        for (const notify of available) notify();
      };
      const loading = draftId
        ? invoke<string>("read_draft_preview", { id: draftId, image: file })
        : attachment
          ? invoke<string>("read_attachment_preview", { id: file })
          : readImagePreview(project, file);
      void loading
        .then((value) => {
          if (!active) {
            release?.();
            return;
          }
          if (
            value.startsWith("data:image/png;base64,") &&
            typeof URL.createObjectURL === "function"
          ) {
            const bytes = Uint8Array.from(
              atob(value.split(",", 2)[1]),
              (char) => char.charCodeAt(0),
            );
            objectUrl = URL.createObjectURL(
              new Blob([bytes], { type: "image/png" }),
            );
          }
          loaded = true;
          setSrc(objectUrl ?? value);
        })
        .catch((reason) => {
          if (active) setError(String(reason));
          release?.();
        });
    };
    available.add(request);
    request();
    return () => {
      active = false;
      available.delete(request);
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      if (loaded) release?.();
      // 已发出的读取在原生侧排空，再释放解码名额，不遗留等待请求。
      setSrc("");
      setError("");
    };
    // 缩略图本身不改变订阅；在离屏时按上面的生命周期释放。
  }, [project, file, near, enabled, attachment, draftId, invalid]);
  return {
    src: near && enabled && !invalid ? src : "",
    error: near && enabled ? (invalid ? "图片解码失败" : error) : "",
    onError: () => setInvalid(true),
  };
}
