import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import HighlightedCode from "./highlighted-code";
import { CopyButton } from "./copy-button";
import { ChatTimeline } from "./timeline";
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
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
