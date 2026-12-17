// @vitest-environment jsdom
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { Markdown } from '../web';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
const fenced = (language: string, code: string) =>
  `\`\`\`${language}\n${code}\n\`\`\``;

test('带语言的代码块与工具共用语法配色，保留缩进、末尾换行和 HTML 原文', async () => {
  const code = 'const node = "<img src=x>";\n  // 注释';
  const { container } = render(<Markdown text={fenced('tsx', code)} />);
  const block = container.querySelector('pre code.language-tsx');
  expect(block?.textContent).toBe(`${code}\n`);
  await waitFor(() =>
    expect(block?.querySelector('.hljs-keyword')?.textContent).toBe('const'),
  );
  expect(block?.querySelector('.hljs-string')?.textContent).toBe(
    '"<img src=x>"',
  );
  expect(block?.textContent).toBe(`${code}\n`);
  expect(container.querySelector('img')).toBeNull();
});

test('只高亮明确支持的语言，行内代码、纯文本、未知语言和超长代码保持原文', async () => {
  const code = 'const value = 1;';
  const plain = [
    ['', code],
    ['text', code],
    ['unknown', code],
    ['ts', `${code}${'x'.repeat(4096)}`],
    ['ts', `${code.padEnd(330)}\n`.repeat(201)],
  ] as const;
  const text = [
    '`const`',
    ...plain.map(([lang, body]) => fenced(lang, body)),
    fenced('ts', code),
  ].join('\n\n');
  const { container } = render(<Markdown text={text} />);
  await waitFor(() =>
    expect(container.querySelector('.hljs-keyword')?.textContent).toBe('const'),
  );
  expect(container.querySelector('p code')?.textContent).toBe('const');
  expect(container.querySelectorAll('.hljs-keyword')).toHaveLength(1);
  const blocks = container.querySelectorAll('pre code');
  for (const [i, [, body]] of plain.entries()) {
    expect(blocks[i]?.textContent).toBe(`${body}\n`);
    expect(blocks[i]?.querySelector('[class^=hljs-]')).toBeNull();
  }
});

test('长代码在进入视口时继续高亮，翻页前后都能读到完整原文', async () => {
  let enterViewport: () => void;
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
        enterViewport = () => callback([{ isIntersecting: true }]);
      }
      observe() {}
      disconnect() {}
    },
  );
  const code = `const first = 1;\n${'// line\n'.repeat(199)}const last = 2;`;
  const { container } = render(<Markdown text={fenced('ts', code)} />);
  const block = container.querySelector('pre');
  const keywords = () => block?.querySelectorAll('.hljs-keyword');
  await waitFor(() => expect(keywords()).toHaveLength(1));
  expect(block?.textContent).toBe(`${code}\n`);
  act(() => enterViewport());
  await waitFor(() => expect(keywords()).toHaveLength(2));
  expect(block?.textContent).toBe(`${code}\n`);
});
