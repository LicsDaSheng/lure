import { expect, test } from 'vitest';
import { chunkSize, editChanges } from '../contract';
import { appliedChanges, proposedChanges } from '../worker';

const ref = { entryId: 123, callId: 'call' };
test('兼容 SDK 修复的替换参数，不带出多余字段和空行', () => {
  const changes = proposedChanges(
    {
      edits: JSON.stringify({ oldText: 'one\r\ntwo\r\n', newText: 'three' }),
      oldText: 'x',
      newText: '',
      content: '不应回传',
    },
    ref,
  );
  expect(editChanges.parse(changes)).toEqual({
    source: 'proposed',
    code: '@@\n-one\n-two\n+three\n@@\n-x',
    additions: 1,
    deletions: 3,
  });
  expect(proposedChanges({ edits: '[', content: '正文' }, ref)).toBeUndefined();
  expect(appliedChanges({ patch: 'not a display diff' }, ref)).toBeUndefined();
  expect(appliedChanges({ diff: {} }, ref)).toBeUndefined();
});

test('长行截断不拆开 Unicode 字符，统计完整增删行数', () => {
  const first = `+1 ${'x'.repeat(chunkSize - 4)}`;
  const changes = appliedChanges(
    { diff: `${first}😀\n-2 gone\n+2 new`, patch: '不要回传' },
    ref,
  );
  expect(editChanges.parse(changes)).toEqual({
    source: 'applied',
    code: first,
    additions: 2,
    deletions: 1,
    more: ref,
  });
});
