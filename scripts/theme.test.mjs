import { readFileSync } from 'node:fs';
import { generate, parse } from 'css-tree';
import { expect, it } from 'vitest';

const source = readFileSync('src/renderer/styles/theme.css', 'utf8');
const themes = parse(source)
  .children.toArray()
  .map((rule) =>
    Object.fromEntries(
      rule.block.children
        .toArray()
        .map((d) => [d.property, generate(d.value).trim()]),
    ),
  );

function luminance(color) {
  const [r, g, b] = color
    .slice(1)
    .match(/../g)
    .map((channel) => {
      const c = Number.parseInt(channel, 16) / 255;
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
  return r * 0.2126 + g * 0.7152 + b * 0.0722;
}

it('两种主题均定义工作区、代码和状态令牌', () => {
  expect(themes).toHaveLength(2);
  expect(Object.keys(themes[0]).sort()).toEqual(Object.keys(themes[1]).sort());
  for (const theme of themes) {
    expect(theme['--syntax-function']).not.toBe(theme['--diff-add']);
    expect(theme['--hover']).not.toBe(theme['--selected']);
    expect(theme['--input']).not.toBe(theme['--content']);
  }
});

it.each(themes.map((theme) => [theme['color-scheme'], theme]))(
  '%s 文字与实际使用的背景满足项目对比度要求',
  (_, theme) => {
    const pairs = {
      content: [
        'foreground',
        'heading',
        'muted-foreground',
        'subtle-foreground',
        'error',
        'warning',
        'primary',
        'success',
        'thinking',
        'trace-user',
        'trace-tool',
      ],
      input: ['foreground', 'placeholder', 'primary'],
      sidebar: ['sidebar-text', 'muted-foreground', 'subtle-foreground'],
      popover: ['foreground', 'muted-foreground', 'subtle-foreground'],
      selected: ['primary', 'heading'],
      primary: ['primary-foreground'],
      disabled: ['disabled-foreground'],
      'chat-user-bg': ['chat-user-text'],
      terminal: ['code-text', 'error'],
      'diff-add-bg': ['diff-add'],
      'diff-remove-bg': ['diff-remove'],
    };
    const syntax = Object.keys(theme)
      .filter((key) => key.startsWith('--syntax-'))
      .map((key) => key.slice(2));
    for (const key of ['code', 'diff-add-bg', 'diff-remove-bg']) {
      pairs[key] = [...(pairs[key] ?? []), 'code-text', ...syntax];
    }
    for (const [background, colors] of Object.entries(pairs)) {
      for (const color of colors) {
        const label = `${theme['color-scheme']} ${color} on ${background}`;
        const [lo, hi] = [color, background]
          .map((key) => {
            const value = theme[`--${key}`];
            expect(value, label).toMatch(/^#[\da-f]{6}$/i);
            return luminance(value);
          })
          .sort((a, b) => a - b);
        expect((hi + 0.05) / (lo + 0.05), label).toBeGreaterThanOrEqual(4.5);
      }
    }
  },
);
