import { useMemo, type ReactNode } from "react";
import { createLowlight } from "lowlight";
import javascript from "highlight.js/lib/languages/javascript";
import typescript from "highlight.js/lib/languages/typescript";
import json from "highlight.js/lib/languages/json";
import bash from "highlight.js/lib/languages/bash";
import python from "highlight.js/lib/languages/python";
import rust from "highlight.js/lib/languages/rust";
import css from "highlight.js/lib/languages/css";
import xml from "highlight.js/lib/languages/xml";
import yaml from "highlight.js/lib/languages/yaml";
import diff from "highlight.js/lib/languages/diff";
const highlighter = createLowlight({
  javascript,
  typescript,
  json,
  bash,
  python,
  rust,
  css,
  xml,
  yaml,
  diff,
});
type Token = ReturnType<typeof highlighter.highlight>["children"][number];
function renderToken(token: Token, key: number): ReactNode {
  if (token.type === "text") return token.value;
  if (token.type === "element")
    return (
      <span
        key={key}
        className={
          Array.isArray(token.properties.className)
            ? token.properties.className.join(" ")
            : undefined
        }
      >
        {token.children.map((child, index) => renderToken(child, index))}
      </span>
    );
  return null;
}
export default function HighlightedCode({
  text,
  language,
}: {
  text: string;
  language: string;
}) {
  const tokens = useMemo(() => {
    if (text.length > 20000 || !highlighter.registered(language)) return null;
    try {
      return highlighter.highlight(language, text).children;
    } catch {
      return null;
    }
  }, [language, text]);
  return <code>{tokens ? tokens.map(renderToken) : text}</code>;
}
