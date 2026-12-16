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
    'zustand',
    '@radix-ui',
  ],
  shared: ['zod'],
  preload: ['electron'],
  main: ['electron', 'zod'],
  agent: ['@earendil-works'],
};
for (const file of readdirSync('src', { recursive: true })) {
  if (!/\.tsx?$/.test(file) || file.includes('.test.')) continue;
  const scope = file.split(/[\\/]/)[0];
  const source = ts.createSourceFile(
    file,
    readFileSync(`src/${file}`, 'utf8'),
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
      const dest = relative('src', resolve('src', dirname(file), id)).split(
        /[\\/]/,
      )[0];
      const valid = id.startsWith('.')
        ? [scope, 'shared'].includes(dest) ||
          (scope === 'renderer' && id.endsWith('/assets/logo.svg'))
        : allowed[scope].includes(id.split('/')[0]) ||
          (['main', 'agent'].includes(scope) && isBuiltin(id));
      if (!valid) throw Error(`${file} 禁止依赖 ${id}`);
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
}
