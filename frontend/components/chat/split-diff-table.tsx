import { lazy, Suspense } from "react";
import type { DiffRow, DiffSide } from "../../lib/split-diff";
const HighlightedCode = lazy(() => import("./highlighted-code"));
const languages: Record<string, string> = {
  ts: "typescript",
  tsx: "typescript",
  js: "javascript",
  jsx: "javascript",
  mjs: "javascript",
  rs: "rust",
  py: "python",
  sh: "bash",
  json: "json",
  css: "css",
  html: "xml",
  xml: "xml",
  yaml: "yaml",
  yml: "yaml",
};
function Side({ side, language }: { side?: DiffSide; language?: string }) {
  return (
    <td className={"split-cell " + (side?.change ?? "")}>
      <div>
        <span className="split-number">
          {side?.number ??
            (side?.change === "add"
              ? "+"
              : side?.change === "remove"
                ? "−"
                : "")}
        </span>
        <span className="split-source">
          {side &&
            (language ? (
              <Suspense fallback={<code>{side.text}</code>}>
                <HighlightedCode text={side.text} language={language} />
              </Suspense>
            ) : (
              <code>{side.text}</code>
            ))}
        </span>
      </div>
    </td>
  );
}
export function SplitDiffTable({
  rows,
  file,
}: {
  rows: DiffRow[];
  file: string;
}) {
  const language =
    rows.length <= 400
      ? languages[file.split(".").at(-1)?.toLowerCase() ?? ""]
      : undefined;
  return (
    <table aria-label="文件差异" className="split-diff">
      <thead>
        <tr>
          <th scope="col">old</th>
          <th scope="col">new</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row, i) => (
          <tr key={i}>
            {row.separator !== undefined ? (
              <td colSpan={2} className="split-separator">
                {row.separator}
              </td>
            ) : (
              <>
                <Side side={row.left} language={language} />
                <Side side={row.right} language={language} />
              </>
            )}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
