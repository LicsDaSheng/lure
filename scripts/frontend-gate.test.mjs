import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { devNull, tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { checkSource } from './frontend-rules.mjs';

const hex = (value) => `#${value}`;
const theme = 'src/renderer/styles/theme.css';
const globalCss = 'src/renderer/styles/global.css';
// Do not inherit an outer Git hook's index or the developer's global hooks.
const env = {
  ...Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')),
  ),
  GIT_CONFIG_GLOBAL: devNull,
  GIT_CONFIG_NOSYSTEM: '1',
};

it.each(['app.ts', 'plugins/view.tsx', 'src/feature.css'])(
  'R1 按物理行计数，允许 1000 行和可选末尾换行 %s',
  (path) => {
    const source = '/* line */\r\n'.repeat(1000);
    expect(checkSource(path, source)).toEqual([]);
    expect(checkSource(path, source.trimEnd())).toEqual([]);
    expect(checkSource(path, `${source}/* extra */`)).toEqual([
      expect.stringMatching(/:1001 .*R1.*1000/),
    ]);
  },
);

it('R2 仅令牌文件可定义十六进制颜色，包括透明色、渐变、回退值和自定义属性', () => {
  const css = `.test {
    --custom: ${hex('97A')};
    background: linear-gradient(${hex('abcd')}, var(--accent, ${hex('A12bCd')}));
    box-shadow: 0 1px 4px ${hex('00000008')};
  }`;
  expect(checkSource(theme, css)).toEqual([]);
  const errors = checkSource('plugins/other/theme.css', css);
  expect(errors).toHaveLength(4);
  expect(errors[0]).toContain('plugins/other/theme.css:2');
  expect(errors.every((e) => e.includes('R2') && e.includes(theme))).toBe(true);
});

it('R2 检查脚本字符串、模板、JSX 和实用类，保留注释、私有字段和 CSS ID', () => {
  const value = hex('abc');
  const code = [
    `const color = "${value}";`,
    `const shadow = \`0 \${y}px ${value}\`;`,
    `<i fill="${value}" className="bg-[${value}]" />;`,
  ].join('\n');
  expect(checkSource('card.tsx', code)).toHaveLength(4);
  expect(checkSource('color.ts', code.split('\n')[0])[0]).toMatch(/R2/);
  expect(
    checkSource('view.ts', `// ${value}\nclass A { ${value} = 1 }`),
  ).toEqual([]);
  expect(
    checkSource(
      'view.css',
      `/* ${value} */ ${value} { filter: url(${value}); }`,
    ),
  ).toEqual([]);
  expect(
    checkSource(
      'refs.ts',
      `const ids = ["${hex('12345')}","${hex('abcdef0')}","url(${value})"]`,
    ),
  ).toEqual([]);
  expect(
    checkSource(
      'links.tsx',
      `
    document.querySelector("${value}");
    const link = <a href="${hex('feed')}">链接</a>;
    const use = <use href={"${value}"} />;
  `,
    ),
  ).toEqual([]);
});

it('HTML 的样式块、内联声明、颜色属性和脚本同样受门禁保护', () => {
  const color = hex('Ab34Ef');
  const errors = checkSource(
    'index.html',
    [
      `<!-- <style>.panel { color: ${color} }</style> -->`,
      '<style>',
      `.panel { color: ${color} }`,
      '</style>',
      `<div style="background:${color}"></div>`,
      `<svg><path fill="${color}"/></svg>`,
      `<script>const color = "${color}"</script>`,
      `<a href="${color}">链接</a>`,
    ].join('\n'),
  );
  expect(errors.map((e) => e.split(' ').slice(0, 2).join(' ')).sort()).toEqual([
    'index.html:3 [R2]',
    'index.html:3 [R3]',
    'index.html:5 [R2]',
    'index.html:6 [R2]',
    'index.html:7 [R2]',
  ]);
});

it('R3 识别全局、组合、媒体查询和伪类中的受保护目标，允许独立子元素', () => {
  const selectors = [
    '.panel',
    '.row + .row',
    '.page .model-button:hover',
    ':where(.panel, .foo)',
    'button:disabled',
    'button[disabled]',
    'button[aria-disabled=true]',
    '[role="switch"]',
  ];
  for (const selector of selectors) {
    const css = `@media (min-width: 1px) {\n.other, ${selector} { margin: 0 } }`;
    expect(checkSource(globalCss, css)).toEqual([]);
    expect(checkSource('plugins/screen.css', css)).toEqual([
      expect.stringMatching(/screen\.css:2 .*R3.*global\.css/),
    ]);
  }
  expect(
    checkSource(
      'view.css',
      '.panel .title, .row-local, .local button, .x:not(.panel) { display: grid }',
    ),
  ).toEqual([]);
});

it.each([
  [':root[data-theme=dark]', theme],
  ['.chat-composer:focus-within', 'src/renderer/styles/workspace.css'],
  ['.chat-markdown', 'plugins/markdown/markdown.css'],
  ['.work-entry', 'plugins/tools/coding-cards.css'],
  ['.tool-code', 'plugins/tools/code-block.css'],
  ['.chat-code-block .hljs-keyword', 'plugins/tools/code-block.css'],
])('R3 限定 %s 的定义位置', (selector, owner) => {
  const css = `${selector} { color: var(--foreground); }`;
  expect(checkSource(owner, css)).toEqual([]);
  expect(checkSource('new.css', css)[0]).toContain(owner);
});

it('提交检查使用暂存快照，工作区检查包含未跟踪文件并忽略已删除文件', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'lure-gate-'));
  const git = (...args) => execFileSync('git', args, { cwd, env });
  const run = (...args) =>
    spawnSync(
      process.execPath,
      [join(import.meta.dirname, 'frontend-gate.mjs'), ...args],
      { cwd, env, encoding: 'utf8' },
    );
  try {
    git('init', '-q');
    const path = join(cwd, '中文 文件.css');
    writeFileSync(path, '.panel {}');
    git('add', '.');
    writeFileSync(path, '.local {}');
    const bad = run('--staged');
    expect(bad.status).toBe(1);
    expect(bad.stderr).toContain('中文 文件.css:1');
    expect(run().status).toBe(0);
    git('add', '.');
    rmSync(path);
    writeFileSync(join(cwd, 'extra.ts'), `const color = "${hex('abc')}";`);
    expect(run('--staged').status).toBe(0);
    expect(run().stderr).toContain('extra.ts:1');
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

it('自动启用仓库钩子，保留已配置的钩子路径', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'lure-hooks-'));
  const git = (...args) =>
    execFileSync('git', args, { cwd, env, encoding: 'utf8' });
  const install = () =>
    execFileSync(
      process.execPath,
      [join(import.meta.dirname, 'install-hooks.mjs')],
      { cwd, env, stdio: 'pipe' },
    );
  try {
    git('init', '-q');
    install();
    expect(git('config', '--local', '--get', 'core.hooksPath').trim()).toBe(
      '.githooks',
    );
    git('config', '--local', 'core.hooksPath', 'existing');
    install();
    expect(git('config', '--local', '--get', 'core.hooksPath').trim()).toBe(
      'existing',
    );
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
