import stripAnsi from "strip-ansi";

/** 扩展状态是终端格式的纯文本，不将颜色码转换为 HTML 或修改消息正文。 */
export function plainExtensionStatus(value: string): string {
  // 部分扩展链路已去掉 ESC，但保留了数字 SGR；只在状态文本中兼容此形式。
  return stripAnsi(value).replace(/\[\d{1,3}(?:[;:]\d{0,3})*m/g, "");
}
