import { useLayoutEffect, useRef, type ReactNode } from "react";
import { useNearViewport } from "./image-budget";

/** 离屏只保留高度，不保留 Markdown 树、工具详情或图像。 */
export function NearbyContent({ children }: { children: ReactNode }) {
  const host = useRef<HTMLDivElement>(null);
  const height = useRef(80);
  const visible = useNearViewport(host, "320px");
  useLayoutEffect(() => {
    const box = host.current;
    if (!visible || !box) return;
    const measure = () => {
      height.current = Math.max(24, box.offsetHeight);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    return () => {
      observer.disconnect();
    };
  }, [visible]);
  return (
    <div ref={host} style={visible ? undefined : { height: height.current }}>
      {visible && children}
    </div>
  );
}
