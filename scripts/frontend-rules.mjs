import { createRequire } from 'node:module';
import { parse, walk } from 'css-tree';
import ts from 'typescript';

const tokens = 'src/renderer/styles/theme.css';
const maxLines = 1000;
const hex = /#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})(?![\w-])/gi;

// Only the target of a selector is protected. A component may style its own
// descendants of .panel, for example, without taking ownership of .panel.
const shared = {
  [tokens]: [':root'],
  'src/renderer/styles/global.css': [
    'html',
    'body',
    '#root',
    'p',
    'button',
    'h2',
    '[role=switch]',
    '.panel',
    '.row',
    '.model-actions',
    '.model-button',
    '.model-primary',
    '.model-danger',
    '.model-retry',
  ],
  'src/renderer/styles/workspace.css': [
    '.workspace-page',
    '.chat-composer',
    '.chat-user-bubble',
    '.chat-submit',
    '.chat-picker',
    '.project-status',
  ],
  'plugins/markdown/markdown.css': [
    '.chat-markdown',
    '.chat-code-block',
    '.chat-code-heading',
  ],
  'plugins/tools/coding-cards.css': [
    '.work-entry',
    '.work-activity',
    '.work-terminal',
    '.work-status',
  ],
  'plugins/tools/code-block.css': [
    '.tool-code',
    '.tool-code-header',
    '.tool-code-actions',
    '.tool-diff',
    '.diff-line',
    '.hljs-*',
  ],
};
const owners = new Map(
  Object.entries(shared).flatMap(([path, names]) =>
    names.map((name) => [name, path]),
  ),
);

function* targets(selector, scoped = false) {
  const parts = selector.children.toArray();
  const last = parts.findLastIndex((part) => part.type === 'Combinator');
  const target = parts.slice(last + 1);
  const local =
    scoped ||
    last >= 0 ||
    target.some((part) =>
      ['ClassSelector', 'IdSelector', 'NestingSelector'].includes(part.type),
    );
  for (const part of target) {
    if (part.type === 'ClassSelector') yield `.${part.name}`;
    if (part.type === 'IdSelector') yield `#${part.name}`;
    if (part.type === 'TypeSelector' && !local) yield part.name.toLowerCase();
    if (
      part.type === 'AttributeSelector' &&
      part.name.name === 'role' &&
      part.matcher === '=' &&
      (part.value.name ?? part.value.value) === 'switch'
    )
      yield '[role=switch]';
    if (part.type !== 'PseudoClassSelector') continue;
    if (part.name === 'root') yield ':root';
    if (
      ['is', 'where'].includes(part.name.toLowerCase()) &&
      part.children?.first?.type === 'SelectorList'
    ) {
      for (const child of part.children.first.children)
        yield* targets(child, local);
    }
  }
}

function checkCss(path, source, report, context = 'stylesheet', line = 1) {
  const ast = parse(source, {
    context,
    line,
    positions: true,
    parseCustomProperty: true,
    onParseError(error) {
      report(
        error.line,
        'R3',
        `CSS 解析失败，无法检查选择器：${error.message}`,
      );
    },
  });
  walk(ast, (node) => {
    if (
      node.type === 'Hash' &&
      path !== tokens &&
      /^(?:[a-f\d]{3,4}|[a-f\d]{6}|[a-f\d]{8})$/i.test(node.value)
    ) {
      report(
        node.loc.start.line,
        'R2',
        `颜色 #${node.value} 只能定义在 ${tokens}`,
      );
    }
    if (node.type !== 'Rule' || node.prelude.type !== 'SelectorList') return;
    for (const selector of node.prelude.children) {
      for (const name of new Set(targets(selector))) {
        const owner = owners.get(name.startsWith('.hljs-') ? '.hljs-*' : name);
        if (owner && path !== owner)
          report(selector.loc.start.line, 'R3', `${name} 只能定义在 ${owner}`);
      }
    }
  });
}

function isReference(node) {
  const parent = ts.isJsxExpression(node.parent)
    ? node.parent.parent
    : node.parent;
  if (ts.isJsxAttribute(parent))
    return /^(href|xlinkHref|src)$/i.test(parent.name.text);
  return (
    ts.isCallExpression(parent) &&
    ts.isPropertyAccessExpression(parent.expression) &&
    ['querySelector', 'querySelectorAll', 'matches', 'closest'].includes(
      parent.expression.name.text,
    )
  );
}

function checkLiterals(path, source, report, lineOffset = 0) {
  if (!source.match(hex)) return;
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true);
  function visit(node) {
    if (
      (ts.isStringLiteral(node) || ts.isTemplateLiteralToken(node)) &&
      !isReference(node)
    ) {
      const raw = node.getText(file);
      for (const match of raw.matchAll(hex)) {
        if (/(?:url\(\s*['"]?|[\w/])$/i.test(raw.slice(0, match.index)))
          continue;
        const { line } = file.getLineAndCharacterOfPosition(
          node.getStart(file) + match.index,
        );
        report(
          lineOffset + line + 1,
          'R2',
          `颜色 ${match[0]} 只能定义在 ${tokens}`,
        );
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
}

function checkHtml(path, source, report) {
  // Only load the HTML parser for documents with styles or hash literals.
  if (!/<style\b|\bstyle\s*=|#/i.test(source)) return;
  const { JSDOM } = createRequire(import.meta.url)('jsdom');
  const dom = new JSDOM(source, { includeNodeLocations: true });
  const { document } = dom.window;
  for (const node of document.querySelectorAll('style,script')) {
    const line = dom.nodeLocation(node).startTag.endLine;
    if (node.localName === 'style')
      checkCss(path, node.textContent, report, 'stylesheet', line);
    else checkLiterals('inline.js', node.textContent, report, line - 1);
  }
  for (const node of document.querySelectorAll(
    '[style],[fill],[stroke],[color],[bgcolor]',
  )) {
    for (const { name, value } of node.attributes) {
      if (!['style', 'fill', 'stroke', 'color', 'bgcolor'].includes(name))
        continue;
      const line = dom.nodeLocation(node).attrs[name].startLine;
      checkCss(
        path,
        name === 'style' ? value : `${name}:${value}`,
        report,
        'declarationList',
        line,
      );
    }
  }
  dom.window.close();
}

export function checkSource(path, source) {
  const errors = [];
  function report(line, rule, message) {
    errors.push(`${path}:${line} [${rule}] ${message}`);
  }
  if (/\.(tsx?|css)$/i.test(path)) {
    const lines =
      source.split(/\r\n?|\n/).length - Number(/(?:\r|\n)$/.test(source));
    if (lines > maxLines)
      report(
        maxLines + 1,
        'R1',
        `文件共 ${lines} 行，最多 ${maxLines} 行，请按职责拆分`,
      );
  }
  if (/\.css$/i.test(path)) checkCss(path, source, report);
  else if (/\.html?$/i.test(path)) checkHtml(path, source, report);
  else checkLiterals(path, source, report);
  return errors;
}
