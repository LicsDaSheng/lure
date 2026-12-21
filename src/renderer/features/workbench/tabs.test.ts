import { expect, test } from 'vitest';
import { createTabs } from './tabs';

test('预览替换、保留、跨工作树同名文件、最近访问顺序和关闭相互独立', () => {
  const t = createTabs();
  const view = () => t.get('p');
  t.chat('p', 'a');
  t.file('p', 'one', 'src/a.ts');
  t.file('p', 'one', 'src/b.ts');
  expect(view().items.map((x) => x.id)).toEqual([
    'chat:a',
    'file:one:src/b.ts',
  ]);
  t.keep('p', view().active ?? '');
  t.file('p', 'two', 'src/b.ts');
  expect(view().items).toHaveLength(3);
  t.file('p', 'one', 'src/b.ts');
  t.file('p', 'two', 'README.md');
  expect(view().items.map((x) => x.id)).toEqual([
    'chat:a',
    'file:one:src/b.ts',
    'file:two:README.md',
  ]);
  t.move('p', 'chat:a', 'file:two:README.md');
  expect(view().items.at(-1)?.id).toBe('chat:a');
  t.close('p', view().active ?? '');
  expect(view().active).toBe('file:one:src/b.ts');
  t.close('p', view().active ?? '');
  expect(view().active).toBe('chat:a');
  t.close('p', 'chat:a');
  expect(view().active).toBeUndefined();
});
test('空白草稿原地变成对话，不影响其他项目或已开的标签', () => {
  const t = createTabs();
  t.chat('p', null);
  t.chat('p', null);
  t.chat('q', null);
  t.chat('p', 'a', 'chat:blank');
  t.chat('p', 'b');
  t.chat('p', 'a');
  expect(t.get('p').items.map((x) => x.id)).toEqual(['chat:a', 'chat:b']);
  expect(t.get('q').active).toBe('chat:blank');
  t.drop('p');
  expect(t.get('p').items).toHaveLength(0);
});

test('关闭对话后重新打开保留阅读位置和步骤状态，关闭文件和归档项目清理缓存', () => {
  const tabs = createTabs();
  tabs.chat('p', 'one');
  const saved = tabs.position('p', 'chat:one');
  saved.top = 800;
  saved.expanded.set('step', true);
  tabs.file('p', 'p', 'src/main.ts');
  tabs.position('p', 'file:p:src/main.ts').top = 120;
  tabs.close('p', 'chat:one');
  tabs.close('p', 'file:p:src/main.ts');
  tabs.chat('p', 'one');
  expect(tabs.position('p', 'chat:one').top).toBe(800);
  expect(tabs.position('p', 'chat:one').expanded.get('step')).toBe(true);
  expect(tabs.position('p', 'file:p:src/main.ts').top).toBeUndefined();
  tabs.drop('p');
  expect(tabs.position('p', 'chat:one').top).toBeUndefined();
});
