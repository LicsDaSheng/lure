import { common, createLowlight } from 'lowlight';
import { canHighlight } from './coding-words';

const engine = createLowlight(common);
engine.registerAlias({
  typescript: ['tsx', 'mts', 'cts'],
  javascript: ['jsx', 'mjs', 'cjs'],
  xml: ['vue', 'svelte'],
});
type Node = ReturnType<typeof engine.highlight>['children'][number];
export type Token = { text: string; style: string; offset: number };

// Use only text and token classes from HAST. Never interpret tool output as HTML.
export function highlight(path: string, lines: string[]) {
  const language = path
    .split(/[./\\]/)
    .at(-1)
    ?.toLowerCase();
  const rows: Token[][] = [[]];
  if (!language || !engine.registered(language) || !lines.length) return [];
  const code = lines.join('\n');
  if (!canHighlight(code, lines)) return [];
  let offset = 0;
  function visit(node: Node, style = '') {
    if (node.type === 'element') {
      const names = node.properties.className;
      for (const child of node.children)
        visit(child, Array.isArray(names) ? names.join(' ') : style);
    } else if (node.type === 'text') {
      for (const [i, text] of node.value.split('\n').entries()) {
        if (i) rows.push([]);
        if (text) rows.at(-1)?.push({ text, style, offset });
        offset += text.length;
      }
    }
  }
  for (const node of engine.highlight(language, code).children) visit(node);
  return rows;
}
