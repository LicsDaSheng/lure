import { readdirSync, readFileSync } from 'node:fs';
import { isBuiltin } from 'node:module';
import { dirname, relative, resolve } from 'node:path';
import ts from 'typescript';

const allowed = {
  renderer: [
    'react',
    'react-dom',
    'react-markdown',
    'remark-gfm',
    'lucide-react',
    'lowlight',
    'zustand',
    '@radix-ui',
  ],
  shared: ['zod'],
  preload: ['electron'],
  main: ['electron', 'zod'],
  agent: ['@earendil-works'],
};
// Static plugin facets have the same process boundaries as src/.
function scopeOf(file) {
  const [root, folder, name] = file.split(/[\\/]/);
  if (root === 'src') return folder;
  if (root === 'plugins' && folder === 'markdown') return 'renderer';
  if (root === 'plugins' && folder === 'subagents') {
    if (/^contract(\.ts)?$/.test(name)) return 'shared';
    return /^web(\.tsx)?$/.test(name) || name.endsWith('.css')
      ? 'renderer'
      : 'agent';
  }
  if (root === 'plugins' && folder === 'tools') {
    if (/^contract(\.ts)?$/.test(name)) return 'shared';
    if (/^worker(\.ts)?$/.test(name)) return 'agent';
    return 'renderer';
  }
}
const files = ['src', 'plugins'].flatMap((root) =>
  readdirSync(root, { recursive: true }).map((file) => `${root}/${file}`),
);
for (const file of files) {
  if (!/\.tsx?$/.test(file) || file.includes('.test.')) continue;
  const scope = scopeOf(file);
  const source = ts.createSourceFile(
    file,
    readFileSync(file, 'utf8'),
    ts.ScriptTarget.Latest,
  );
  function visit(node) {
    const call =
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        node.expression.getText(source) === 'require');
    const spec = call
      ? node.arguments[0]
      : ts.isImportDeclaration(node) || ts.isExportDeclaration(node)
        ? node.moduleSpecifier
        : undefined;
    if (spec) {
      const id = spec.text ?? '';
      const conversationRpc =
        [
          'src/shared/conversation-rpc.ts',
          'src/preload/conversation-rpc.ts',
          'src/main/services/conversation-rpc.ts',
        ].includes(file) &&
        [
          '@earendil-works/chord',
          '@earendil-works/chord/context',
          '@earendil-works/chord/json',
          '@earendil-works/chord/watch',
        ].includes(id);
      const dest = scopeOf(relative('.', resolve(dirname(file), id)));
      const valid = id.startsWith('.')
        ? [scope, 'shared'].includes(dest) ||
          (scope === 'renderer' && id.endsWith('/assets/logo.svg'))
        : (file === 'src/renderer/features/environment/Terminal.tsx' &&
            [
              '@xterm/xterm',
              '@xterm/addon-fit',
              '@xterm/xterm/css/xterm.css',
            ].includes(id)) ||
          conversationRpc ||
          (scope === 'renderer' && id === '@tanstack/react-virtual') ||
          (scope === 'main' && id === '@parcel/watcher') ||
          (file.replaceAll('\\', '/') === 'src/agent/skills/parser.ts' &&
            id === 'js-yaml') ||
          allowed[scope].includes(id.split('/')[0]) ||
          (['main', 'agent'].includes(scope) && isBuiltin(id));
      if (!valid) throw Error(`${file} 禁止依赖 ${id}`);
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
}
