import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import HighlightedCode from "./highlighted-code";
import { CopyButton } from "./copy-button";
import { ChatTimeline } from "./timeline";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
afterEach(() => {
  cleanup();
  clearMocks();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});
beforeEach(() =>
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: vi.fn(async () => {}) },
  }),
);
it("高亮仅生成文本和 span，HTML 代码不能创建可执行节点", () => {
  const code = '<script>alert(1)</script><img src="x" onerror="alert(2)">';
  const view = render(<HighlightedCode text={code} language="html" />);
  expect(view.container.querySelector("script,img")).toBeNull();
  expect(view.container.textContent).toBe(code);
});
it("未知语言与超长代码回退纯文本", () => {
  const view = render(
    <HighlightedCode text="const x = 1" language="unknown" />,
  );
  expect(view.container.querySelector("span")).toBeNull();
  const text = "const x = 1;".repeat(2000);
  view.rerender(<HighlightedCode text={text} language="javascript" />);
  expect(view.container.querySelector("span")).toBeNull();
  expect(view.container.textContent).toBe(text);
});
it("复制失败有可见反馈，不伪装成功", async () => {
  vi.mocked(navigator.clipboard.writeText).mockRejectedValueOnce(
    new Error("不可用"),
  );
  render(<CopyButton text="内容" label="复制内容" />);
  fireEvent.click(screen.getByRole("button"));
  expect(await screen.findByRole("status")).toHaveProperty(
    "textContent",
    "复制失败，请手动选择",
  );
});
it("失败消息只放回输入框，未完成回答与工具错误保持可见", async () => {
  const retry = vi.fn();
  render(
    <ChatTimeline
      path="/a"
      onError={vi.fn()}
      onRetry={retry}
      items={[
        { id: "u", role: "user", text: "再次检查", delivery: "failed" },
        {
          id: "t",
          role: "tool",
          toolName: "custom",
          toolStatus: "error",
          text: "失败原因",
        },
        {
          id: "a",
          role: "assistant",
          text: "未完成的回答",
          completion: "interrupted",
        },
        { id: "b", role: "assistant", text: "出错的回答", completion: "error" },
      ]}
    />,
  );
  fireEvent.click(
    screen.getByRole("button", { name: "未发送成功，放回输入框" }),
  );
  expect(retry).toHaveBeenCalledWith("再次检查");
  expect(screen.getByText("已停止")).toBeDefined();
  expect(screen.getByText("回复未完成")).toBeDefined();
  expect(screen.getByText("失败")).toBeDefined();
  expect(screen.queryByText("失败原因")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /展开工具详情/ }));
  expect(screen.getByText("失败原因")).toBeDefined();
  expect(screen.queryByRole("button", { name: "复制工具输出" })).toBeNull();
  expect(screen.queryByRole("button", { name: "复制回答" })).toBeNull();
});

it("思考内容紧跟大脑图标，不另起标题或详情行", () => {
  render(
    <ChatTimeline
      path="/a"
      items={[
        { id: "a", role: "assistant", thinking: "**先检查配置**", text: "" },
      ]}
      onRetry={vi.fn()}
      onError={vi.fn()}
    />,
  );
  const entry = screen.getByRole("article", { name: "思考过程" });
  expect(entry.textContent).toBe("先检查配置");
  const strong = screen.getByText("先检查配置");
  expect(strong.tagName).toBe("STRONG");
  expect(entry.querySelector("svg")?.nextElementSibling?.contains(strong)).toBe(
    true,
  );
});

it("运行命令展开为只读 shell 记录，流式输出原位更新", () => {
  const command = 'printf "第一行\\n"\npwd';
  const view = (output: string) => (
    <ChatTimeline
      path="/a"
      onError={vi.fn()}
      onRetry={vi.fn()}
      items={[
        {
          id: "tool:s",
          role: "tool",
          toolName: "bash",
          args: JSON.stringify({ command }),
          toolStatus: "running",
          text: output,
        },
      ]}
    />
  );
  const page = render(view(""));
  expect(screen.queryByRole("group", { name: "Shell 执行记录" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /展开工具详情/ }));
  const shell = screen.getByRole("group", { name: "Shell 执行记录" });
  expect(shell.querySelector("code")?.textContent).toBe(command);
  expect(shell.textContent).toContain("$ ");
  expect(shell.textContent).toContain("等待工具输出…");
  page.rerender(view("第一行\n<em>字面输出</em>"));
  expect(shell.querySelector("samp")?.textContent).toBe(
    "第一行\n<em>字面输出</em>",
  );
  expect(shell.querySelector("em,input,textarea")).toBeNull();
});

it("用户消息为存在的图片路径显示缩略图，并保留原文和复制内容", async () => {
  const calls: unknown[] = [];
  mockIPC((command, args) => {
    expect(command).toBe("read_image_preview");
    calls.push(args);
    const { file } = args as { file: string };
    if (file === "missing.png") throw new Error("文件不存在");
    return `data:image/${file.endsWith("GIF") ? "gif" : "png"};base64,fixture`;
  });
  const text = [
    "请参考 `assets/局部 1.png` 以及 ./assets/对照.GIF。",
    "/本地附件/截图 1.png",
    "missing.png",
    "report.pdf",
    "https://example.com/remote.png",
    "//server/share.png",
  ].join("\n");
  const view = render(
    <ChatTimeline
      path="/a"
      items={[
        { id: "u", role: "user", text, delivery: "sent" },
        {
          id: "a",
          role: "assistant",
          text: "已查看",
          copyReady: true,
          completion: "complete",
        },
      ]}
      onError={vi.fn()}
      onRetry={vi.fn()}
    />,
  );
  expect(
    (await screen.findByRole("img", { name: "截图 1.png" })).getAttribute(
      "src",
    ),
  ).toContain("image/png");
  expect(
    (await screen.findByRole("img", { name: "对照.GIF" })).getAttribute("src"),
  ).toContain("image/gif");
  expect(await screen.findByRole("img", { name: "局部 1.png" })).toBeTruthy();
  expect(screen.queryByRole("img", { name: "missing.png" })).toBeNull();
  expect(screen.queryByRole("alert")).toBeNull();
  expect(calls).toEqual([
    { project: "/a", file: "assets/局部 1.png" },
    { project: "/a", file: "./assets/对照.GIF" },
    { project: "/a", file: "/本地附件/截图 1.png" },
    { project: "/a", file: "missing.png" },
  ]);
  expect(view.container.querySelector(".chat-user-bubble p")?.textContent).toBe(
    text,
  );
  fireEvent.click(screen.getByRole("button", { name: "复制消息" }));
  expect(navigator.clipboard.writeText).toHaveBeenCalledWith(text);
  await screen.findByText("已复制");
});

it("历史消息接近可视区才读取图片，解码失败则只显示原文", async () => {
  let observe!: IntersectionObserverCallback;
  const disconnect = vi.fn();
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(callback: IntersectionObserverCallback) {
        observe = callback;
      }
      observe() {}
      disconnect = disconnect;
    },
  );
  const preview = vi.fn(() => "data:image/png;base64,fixture");
  mockIPC(preview);
  const { unmount } = render(
    <ChatTimeline
      path="/项目"
      items={[{ id: "u", role: "user", text: "旧截图.png" }]}
      onError={vi.fn()}
      onRetry={vi.fn()}
    />,
  );
  expect(preview).not.toHaveBeenCalled();
  act(() =>
    observe(
      [{ isIntersecting: true } as IntersectionObserverEntry],
      {} as IntersectionObserver,
    ),
  );
  const image = await screen.findByRole("img", { name: "旧截图.png" });
  expect(preview).toHaveBeenCalledWith("read_image_preview", {
    project: "/项目",
    file: "旧截图.png",
  });
  fireEvent.error(image);
  expect(screen.queryByRole("img")).toBeNull();
  expect(screen.getByText("旧截图.png")).toBeTruthy();
  unmount();
  expect(disconnect).toHaveBeenCalled();
});
