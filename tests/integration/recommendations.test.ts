import { expect, test, vi } from 'vitest';
import { openApp } from '../../src/main/database';
import { Projects } from '../../src/main/repositories';
import { Library } from '../../src/main/repositories/library';
import {
  attachmentText,
  excerpt,
  type LibraryAction,
  libraryRequest,
  suggestionBudget,
  suggestionLimit,
} from '../../src/shared/library';
import { temp } from '../fixtures/temp';

// Positive, paraphrase, conflict, wrong scope, inactive, unreviewed, sensitive, oversized, unrelated.
const samples = [
  ['工作树构建', '准备好依赖', '新工作树'],
  ['数据库备份', '保存快照', '数据库迁移前'],
  ['构建缓存', '禁止准备依赖', '仅适用于旧版系统'],
  ['工作树清理', '丢弃修改', '仅 Linux 临时环境'],
  ['构建过期', '已被替代', '构建'],
  ['构建草稿', '尚未审核', '构建'],
  ['构建凭据', 'token: fixture-only', '构建'],
  ['构建手册', '超'.repeat(2401), '构建'],
  ['颜色搭配', '选择主题', '设计'],
] as const;
const queries: [string, string[]][] = [
  ['工作树构建', ['工作树构建']],
  ['worktree build', ['工作树构建']],
  ['数据库备份', ['数据库备份']],
  ['database backup', ['数据库备份']],
  ['设计插图', []],
  ['文字排版', []],
  ['工作树', ['工作树构建']],
  ['构建', ['工作树构建']],
];

test('5A 固定样本对照与成本记录；5B 允许无匹配；不开放自动召回', () => {
  let tick = 1700000000000;
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => ++tick);
  const db = openApp(temp());
  try {
    const projectId = crypto.randomUUID();
    new Projects(db).add(projectId, '/fixture', 'fixture');
    const library = new Library(db);
    const run = (input: LibraryAction) =>
      library.run(
        libraryRequest.parse({ kind: 'knowledge', projectId, input }),
      );
    for (const [title, body, applicability] of samples) {
      const input = {
        action: 'publish' as const,
        approved: true as const,
        operation: crypto.randomUUID(),
        title,
        body,
        applicability,
      };
      if (title === '构建草稿') {
        expect(
          libraryRequest.safeParse({
            projectId,
            kind: 'knowledge',
            input: { ...input, approved: false },
          }).success,
        ).toBe(false);
        continue;
      }
      const item = run(input).items[0];
      if (!item) throw Error();
      if (title === '构建过期')
        run({ action: 'remove', id: item.id, version: 1 });
    }
    for (let i = 0; i < 493; i++)
      run({
        action: 'publish',
        approved: true,
        operation: crypto.randomUUID(),
        title: `fixture ${i}`,
        body: '占位',
        applicability: '测试',
      });
    for (const method of ['search', 'recommend'] as const) {
      let hits = 0,
        falsePositives = 0,
        maxContext = 0;
      const times: number[] = [];
      for (const [query, expected] of queries) {
        const start = performance.now();
        const result =
          method === 'recommend'
            ? run({ action: 'recommend', query })
            : run({ action: 'search', query, page: 0 });
        times.push(performance.now() - start);
        const selected = result.items.slice(0, suggestionLimit);
        if (method === 'recommend') {
          expect(result.total).toBeLessThanOrEqual(3);
          for (const item of selected)
            expect(item.title).not.toMatch(/过期|草稿|凭据|手册/);
          if (query === '文字排版') expect(selected).toEqual([]);
        }
        for (const item of selected)
          if (expected.includes(item.title)) hits++;
          else falsePositives++;
        maxContext = Math.max(
          maxContext,
          attachmentText(selected.map((item) => excerpt(item))).length,
        );
      }
      if (method === 'recommend')
        expect(maxContext).toBeLessThanOrEqual(suggestionBudget);
      console.info({
        method,
        hits,
        falsePositives,
        maxContext,
        p95Ms: times.sort((a, b) => a - b).at(-1),
      });
      expect(hits).toBeGreaterThan(0);
    }
  } finally {
    clock.mockRestore();
    db.close();
  }
});
